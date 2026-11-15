/**
 * 4DGS 容器（.4dgs）解码器 —— 规范 v0.1 的**第二份独立实现**
 *
 * 目的有两个：
 *   1) 生产可用：浏览器里直接读 `.4dgs`，不需要 ONNX 解释器；
 *   2) 规范验收：`verify/check_4dgs_ts.mjs` 用本实现读同一份文件，
 *      与 Python 参考实现（`tools/4dgs/4dgs_ref.py`）的 sha256 / 不变量逐项比对。
 *      两份实现独立写出来还能对上，才说明字节布局真的被规范确定，而不是被某份代码「碰巧」解码。
 *
 * 本文件刻意不依赖引擎其它模块（无 three.js / 无 WebGPU），可在 Node 里跑。
 *
 * 字节布局见 `spec/4dgs-container-v0.1.md`。
 */

/** 文件头固定 32 B，字段顺序与规范表 3-1 一致 */
const HEADER_SIZE = 32;
const TOC_ENTRY_SIZE = 32;

const MAGIC = [0x34, 0x44, 0x47, 0x53]; // "4DGS"

export const CODEC_RAW = 0;
export const CODEC_DEFLATE = 1;
export const CODEC_ZSTD = 2;

export const FLAG_HAS_MOTION = 1 << 0;
export const FLAG_HAS_TIMELINE = 1 << 1;
export const FLAG_HAS_CAMERA = 1 << 2;
export const FLAG_QUANTIZED_POS = 1 << 3;
export const FLAG_HAS_INDEX = 1 << 4;
export const FLAG_HAS_SPZ_BLOB = 1 << 5;
export const FLAG_HAS_COLOR_AMP = 1 << 6;

export type D4GSDtype = 'f32' | 'f16' | 'u32' | 'bytes';

export interface D4GSSectionSpec {
  name: string;
  dtype: D4GSDtype;
  /** 每点元素数；0 表示非逐点 section */
  cols: number;
}

/** section 规格表：必须与规范表 4-1 一致 */
export const SECTION_SPEC: Record<string, D4GSSectionSpec> = {
  POS0: { name: 'pos0', dtype: 'f32', cols: 3 },
  QUAT: { name: 'quat', dtype: 'f32', cols: 4 },
  SCL0: { name: 'scale', dtype: 'f32', cols: 3 },
  COV6: { name: 'cov6', dtype: 'f32', cols: 6 },
  OPAC: { name: 'opacity', dtype: 'f32', cols: 1 },
  SH0C: { name: 'sh', dtype: 'f16', cols: 3 },
  SHAM: { name: 'sh_amp', dtype: 'f16', cols: 3 },
  MOTN: { name: 'motion', dtype: 'f16', cols: 3 },
  MUT0: { name: 'mu_t', dtype: 'f16', cols: 1 },
  SGMT: { name: 'sigma_t', dtype: 'f16', cols: 1 },
  TLIN: { name: 'timeline', dtype: 'bytes', cols: 0 },
  CAMT: { name: 'camera', dtype: 'bytes', cols: 0 },
  CHNK: { name: 'chunks', dtype: 'u32', cols: 4 },
  SPZ4: { name: 'spz', dtype: 'bytes', cols: 0 },
};

export class FourDGSFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FourDGSFormatError';
  }
}

export interface D4GSHeader {
  versionMajor: number;
  versionMinor: number;
  flags: number;
  numPoints: number;
  shDegree: number;
  posEncoding: number;
  timeEncoding: number;
  alignLog2: number;
  startTime: number;
  duration: number;
  sectionCount: number;
  tocOffset: number;
}

export interface D4GSSection {
  fourcc: string;
  name: string;
  codec: number;
  rawSize: number;
  storedSize: number;
  dataOffset: number;
  crc32: number;
  /** 解压后的原始字节 */
  data: Uint8Array;
}

export class FourDGSContainer {
  readonly header: D4GSHeader;
  readonly sections: Map<string, D4GSSection>;
  private readonly byName = new Map<string, D4GSSection>();
  /** 原始文件字节，保留用于体积统计/整文件哈希 */
  readonly raw: Uint8Array;

  constructor(header: D4GSHeader, sections: Map<string, D4GSSection>, raw: Uint8Array) {
    this.header = header;
    this.sections = sections;
    this.raw = raw;
    for (const s of sections.values()) this.byName.set(s.name, s);
  }

  get(name: string): D4GSSection | undefined {
    return this.byName.get(name);
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  /** 时间通道是否完整（三元组语义：缺一不可） */
  get isDynamic(): boolean {
    return this.has('motion') && this.has('mu_t') && this.has('sigma_t');
  }

  /** 以 Float32Array 视图读逐点 section（POS0/COV6/OPAC/QUAT/SCL0） */
  float32(name: string): Float32Array {
    const s = this.require(name, 'f32');
    return new Float32Array(s.data.buffer, s.data.byteOffset, s.data.byteLength / 4);
  }

  /** 以 Float16Array 视图读（SH/MOTN/MUT0/SGMT）；运行时不支持 f16 时抛错 */
  float16(name: string): Uint16Array {
    const s = this.require(name, 'f16');
    return new Uint16Array(s.data.buffer, s.data.byteOffset, s.data.byteLength / 2);
  }

  /**
   * 重组成引擎 `motion.bin` 契约字节：每点 3×u32 = 12 B
   *   word0 = pack2x16(motion.x, motion.y)
   *   word1 = pack2x16(motion.z, mu_t)
   *   word2 = pack2x16(sigma_t, 0)
   * 这里直接操作原始 f16 位模式，不做数值转换，故结果必须与 Python 实现**逐字节相同**。
   */
  toMotionBin(): Uint8Array {
    if (!this.isDynamic) {
      throw new FourDGSFormatError('缺少时间通道 section（motion/mu_t/sigma_t）');
    }
    const n = this.header.numPoints;
    const mot = this.float16('motion');
    const mut = this.float16('mu_t');
    const sgt = this.float16('sigma_t');
    if (mot.length !== n * 3 || mut.length !== n || sgt.length !== n) {
      throw new FourDGSFormatError('时间通道各 section 点数不一致');
    }
    const out = new Uint8Array(n * 12);
    const dv = new DataView(out.buffer);
    for (let i = 0; i < n; i++) {
      const o = i * 12;
      dv.setUint16(o + 0, mot[i * 3 + 0], true);
      dv.setUint16(o + 2, mot[i * 3 + 1], true);
      dv.setUint16(o + 4, mot[i * 3 + 2], true);
      dv.setUint16(o + 6, mut[i], true);
      dv.setUint16(o + 8, sgt[i], true);
      dv.setUint16(o + 10, 0, true);
    }
    return out;
  }

  private require(name: string, dtype: D4GSDtype): D4GSSection {
    const s = this.byName.get(name);
    if (!s) throw new FourDGSFormatError(`缺少 section：${name}`);
    const spec = SECTION_SPEC[s.fourcc];
    if (spec.dtype !== dtype) {
      throw new FourDGSFormatError(`section ${s.fourcc} 的 dtype 是 ${spec.dtype}，不是 ${dtype}`);
    }
    return s;
  }
}

// ---------------------------------------------------------------------------
// CRC32（IEEE 802.3，多项式 0xEDB88320）—— 独立实现，与 zlib.crc32 等价
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// 解压（浏览器与 Node 18+ 都原生支持 DecompressionStream）
// ---------------------------------------------------------------------------

async function inflate(stored: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as any).DecompressionStream;
  if (typeof DS !== 'function') {
    throw new FourDGSFormatError('运行时不支持 DecompressionStream，无法解压 deflate section');
  }
  const stream = new DS('deflate');
  const writer = stream.writable.getWriter();
  void writer.write(stored);
  void writer.close();
  const buf = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buf);
}

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

export interface Parse4DGSOptions {
  /** 是否校验 CRC32（默认 true；生产环境建议保持开启，只在调试时关） */
  verifyCrc?: boolean;
}

export async function parse4DGS(
  input: ArrayBuffer | Uint8Array,
  options: Parse4DGSOptions = {},
): Promise<FourDGSContainer> {
  const verifyCrc = options.verifyCrc !== false;
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < HEADER_SIZE) {
    throw new FourDGSFormatError(`文件过短：${bytes.byteLength} < ${HEADER_SIZE}`);
  }
  for (let i = 0; i < 4; i++) {
    if (bytes[i] !== MAGIC[i]) {
      throw new FourDGSFormatError(
        `magic 不匹配：期望 "4DGS"，实际 ${String.fromCharCode(...bytes.slice(0, 4))}`,
      );
    }
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const versionMajor = dv.getUint8(4);
  const versionMinor = dv.getUint8(5);
  if (versionMajor !== 0) {
    throw new FourDGSFormatError(`不支持的 major 版本 ${versionMajor}（本实现支持 0）`);
  }
  const header: D4GSHeader = {
    versionMajor,
    versionMinor,
    flags: dv.getUint16(6, true),
    numPoints: dv.getUint32(8, true),
    shDegree: dv.getUint8(12),
    posEncoding: dv.getUint8(13),
    timeEncoding: dv.getUint8(14),
    alignLog2: dv.getUint8(15),
    startTime: dv.getFloat32(16, true),
    duration: dv.getFloat32(20, true),
    sectionCount: dv.getUint32(24, true),
    tocOffset: dv.getUint32(28, true),
  };
  if (header.posEncoding !== 0 || header.timeEncoding !== 0) {
    throw new FourDGSFormatError(
      `posEncoding=${header.posEncoding} / timeEncoding=${header.timeEncoding} 在 v0.1 未定义（必须为 0）`,
    );
  }
  if (header.tocOffset + header.sectionCount * TOC_ENTRY_SIZE > bytes.byteLength) {
    throw new FourDGSFormatError(
      `TOC 越界：${header.tocOffset} + ${header.sectionCount}×${TOC_ENTRY_SIZE} > ${bytes.byteLength}`,
    );
  }

  const metas: Array<Omit<D4GSSection, 'data' | 'name'>> = [];
  for (let i = 0; i < header.sectionCount; i++) {
    const off = header.tocOffset + i * TOC_ENTRY_SIZE;
    const fourcc = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
    if (!SECTION_SPEC[fourcc]) {
      throw new FourDGSFormatError(`未知 section fourcc：${fourcc}（v0.1 严格拒绝未登记 section）`);
    }
    const codec = dv.getUint8(off + 4);
    if (codec !== CODEC_RAW && codec !== CODEC_DEFLATE) {
      throw new FourDGSFormatError(`section ${fourcc} 使用未实现 codec=${codec}`);
    }
    const rawSize = dv.getUint32(off + 8, true);
    const storedSize = dv.getUint32(off + 12, true);
    const dataOffset = Number(dv.getBigUint64(off + 16, true));
    const crc = dv.getUint32(off + 24, true);
    if (dataOffset + storedSize > bytes.byteLength) {
      throw new FourDGSFormatError(
        `section ${fourcc} 数据越界：${dataOffset}+${storedSize} > ${bytes.byteLength}（文件被截断？）`,
      );
    }
    metas.push({ fourcc, codec, rawSize, storedSize, dataOffset, crc32: crc });
  }

  const sections = new Map<string, D4GSSection>();
  for (const meta of metas) {
    const stored = bytes.subarray(meta.dataOffset, meta.dataOffset + meta.storedSize);
    if (verifyCrc) {
      const actual = crc32(stored);
      if (actual !== meta.crc32) {
        throw new FourDGSFormatError(
          `section ${meta.fourcc} CRC 校验失败：文件内 0x${meta.crc32.toString(16)} != 实算 0x${actual.toString(16)}`,
        );
      }
    }
    const data = meta.codec === CODEC_DEFLATE ? await inflate(stored) : stored;
    if (data.byteLength !== meta.rawSize) {
      throw new FourDGSFormatError(
        `section ${meta.fourcc} 解压后长度 ${data.byteLength} != TOC 记录 ${meta.rawSize}`,
      );
    }
    const spec = SECTION_SPEC[meta.fourcc];
    if (spec.dtype !== 'bytes') {
      const elemSize = spec.dtype === 'f32' || spec.dtype === 'u32' ? 4 : 2;
      const cols = meta.fourcc === 'SH0C' || meta.fourcc === 'SHAM'
        ? 3 * (header.shDegree + 1) ** 2
        : spec.cols;
      if (data.byteLength % (elemSize * cols) !== 0) {
        throw new FourDGSFormatError(`section ${meta.fourcc} 字节数无法整除 点×列`);
      }
      const points = data.byteLength / (elemSize * cols);
      if (points !== header.numPoints) {
        throw new FourDGSFormatError(
          `section ${meta.fourcc} 点数 ${points} != header.numPoints ${header.numPoints}`,
        );
      }
    }
    sections.set(meta.fourcc, { ...meta, name: spec.name, data });
  }

  // 语义一致性：flags 与 section 必须互相印证
  const hasMotionSections = sections.has('MOTN') && sections.has('MUT0') && sections.has('SGMT');
  const anyMotion = sections.has('MOTN') || sections.has('MUT0') || sections.has('SGMT');
  if (anyMotion && !hasMotionSections) {
    throw new FourDGSFormatError('MOTN/MUT0/SGMT 必须同时存在（时间通道是三元组语义）');
  }
  if (hasMotionSections && !(header.flags & FLAG_HAS_MOTION)) {
    throw new FourDGSFormatError('存在时间通道 section 但 header.flags 未置 FLAG_HAS_MOTION');
  }
  if (!sections.has('SH0C')) {
    throw new FourDGSFormatError('缺少必需 section SH0C');
  }

  return new FourDGSContainer(header, sections, bytes);
}

/** 从 URL 直接加载（浏览器用） */
export async function load4DGS(url: string, options?: Parse4DGSOptions): Promise<FourDGSContainer> {
  const res = await fetch(url);
  if (!res.ok) throw new FourDGSFormatError(`加载 ${url} 失败：HTTP ${res.status}`);
  return parse4DGS(await res.arrayBuffer(), options);
}
