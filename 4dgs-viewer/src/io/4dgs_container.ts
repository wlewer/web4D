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
export const FLAG_HAS_BRAND = 1 << 7;

/**
 * 品牌指纹（规范 §5.3）。与 `tools/4dgs/4dgs_ref.py` 的 `BRAND_ID` 必须逐字相同，
 * `verify/check_brand_watermark.py` 会断言这一点。
 */
export const BRAND_ID = 'd642a93e514ebf10b22d8d920cbc934d';
export const BRAND_SPEC = '4dgs-v0.1';
export const BRAND_MAX_BYTES = 512;

/**
 * 「可忽略 section」白名单：遇到必须**跳过**而不是报错（规范 §5）。
 * 闭集 —— 不在集合里的未知 fourcc 仍然硬拒，否则损坏文件会被静默当成「少了几个字段」渲染。
 */
export const IGNORABLE_FOURCC: ReadonlySet<string> = new Set(['BRND']);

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
  BRND: { name: 'brand', dtype: 'bytes', cols: 0 },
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

/** 品牌水印载荷（规范 §5.3.1）。未知键被忽略，且不参与 bind 计算。 */
export interface D4GSBrand {
  brand: string;
  product: string;
  spec: string;
  bind: string;
  asset?: string;
}

export interface D4GSBrandState {
  /** 解析成功的载荷；无 BRND 或形式非法时为 null */
  payload: D4GSBrand | null;
  /** 载荷存在但形式非法时的原因 */
  error: string;
  /** `bind` 与实算是否一致（失配**不抛异常**，只报告，见 §5.3.3） */
  bindingOk: boolean;
  /** 文件内容实算出的 bind（无 BRND 时为空串） */
  bindActual: string;
}

const BRAND_RE = /^[0-9a-f]{32}$/;
const BIND_RE = /^[0-9a-f]{8}$/;
const ASSET_RE = /^[0-9a-z_-]{1,64}$/;

/**
 * 按规范 §5.3.2 计算内容绑定值。
 * `BRND` 自己必须排除，否则是自引用（§8.2 E24 专测）。
 * 这里刻意用 TOC 里的 crc32 而不是重算：一个 400k 点的文件校验水印是
 * O(section 数) 而不是 O(点数)。
 */
export function contentBind(entries: ReadonlyArray<{ fourcc: string; crc32: number }>): string {
  const kept = entries.filter((e) => !IGNORABLE_FOURCC.has(e.fourcc));
  const buf = new Uint8Array(kept.length * 8);
  const dv = new DataView(buf.buffer);
  kept.forEach((e, i) => {
    for (let k = 0; k < 4; k++) buf[i * 8 + k] = e.fourcc.charCodeAt(k) & 0xff;
    dv.setUint32(i * 8 + 4, e.crc32 >>> 0, true);
  });
  return crc32(buf).toString(16).padStart(8, '0');
}

/** 解析并严格校验品牌载荷。形式错误返回 error，不抛异常。 */
export function parseBrandPayload(raw: Uint8Array): { payload: D4GSBrand | null; error: string } {
  if (raw.byteLength > BRAND_MAX_BYTES) {
    return { payload: null, error: `载荷 ${raw.byteLength} B 超过上限 ${BRAND_MAX_BYTES} B` };
  }
  let obj: unknown;
  try {
    obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch (e) {
    return { payload: null, error: `载荷不是合法 UTF-8 JSON：${String(e)}` };
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return { payload: null, error: '载荷必须是 JSON 对象' };
  }
  const o = obj as Record<string, unknown>;
  for (const k of ['brand', 'product', 'spec', 'bind']) {
    if (typeof o[k] !== 'string' || !o[k]) return { payload: null, error: `缺少必需字符串键 ${k}` };
  }
  if (!BRAND_RE.test(o.brand as string)) {
    return {
      payload: null,
      error: `brand 形式非法：${String(o.brand)}（只接受 32 位小写十六进制）`,
    };
  }
  if (!BIND_RE.test(o.bind as string)) {
    return { payload: null, error: `bind 形式非法：${String(o.bind)}` };
  }
  if (o.asset !== undefined && (typeof o.asset !== 'string' || !ASSET_RE.test(o.asset))) {
    return { payload: null, error: `asset 形式非法：${String(o.asset)}` };
  }
  return {
    payload: {
      brand: o.brand as string,
      product: o.product as string,
      spec: o.spec as string,
      bind: o.bind as string,
      ...(o.asset ? { asset: o.asset as string } : {}),
    },
    error: '',
  };
}

export class FourDGSContainer {
  readonly header: D4GSHeader;
  readonly sections: Map<string, D4GSSection>;
  private readonly byName = new Map<string, D4GSSection>();
  /** 原始文件字节，保留用于体积统计/整文件哈希 */
  readonly raw: Uint8Array;
  /** 品牌水印状态（规范 §5.3） */
  readonly brandState: D4GSBrandState;

  constructor(
    header: D4GSHeader,
    sections: Map<string, D4GSSection>,
    raw: Uint8Array,
    brandState: D4GSBrandState = { payload: null, error: '', bindingOk: true, bindActual: '' },
  ) {
    this.header = header;
    this.sections = sections;
    this.raw = raw;
    this.brandState = brandState;
    for (const s of sections.values()) this.byName.set(s.name, s);
  }

  /** 品牌载荷（无 BRND 或形式非法时为 null） */
  get brand(): D4GSBrand | null {
    return this.brandState.payload;
  }

  /** 水印是否可采信：有载荷且 bind 与实算一致 */
  isGenuineBrand(expected: string = BRAND_ID): boolean {
    return this.brandState.payload?.brand === expected && this.brandState.bindingOk;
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
    // 白名单（IGNORABLE_FOURCC）里的 section 必须跳过；其它未登记 fourcc 硬拒（规范 R5）。
    // 两个方向都有代价：一律宽容会让损坏文件被静默当成「少了几个字段」继续渲染，
    // 一律硬拒会让任何人往文件里塞一个陌生 section 就构成拒绝服务。故只对闭集宽容。
    if (!SECTION_SPEC[fourcc] && !IGNORABLE_FOURCC.has(fourcc)) {
      throw new FourDGSFormatError(
        `未知 section fourcc：${fourcc}（v0.1 严格拒绝未登记且不在可忽略白名单里的 section）`,
      );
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
    // 白名单里的未登记 section 在此拿到一个「按字节透传」的兜底 spec，不做逐点校验
    const spec = SECTION_SPEC[meta.fourcc] ?? { name: meta.fourcc.toLowerCase(), dtype: 'bytes' as const, cols: 0 };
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

  // 品牌水印：形式非法 / 绑定失配 / flag 不一致都**不抛异常**，只报告（规范 §5.3.3）。
  // 硬拒会变成拒绝服务手段：任何人塞一个坏 BRND 就能让文件无法播放。
  const brandState: D4GSBrandState = {
    payload: null,
    error: '',
    bindingOk: true,
    bindActual: '',
  };
  const brandSec = sections.get('BRND');
  if (brandSec) {
    const parsed = parseBrandPayload(brandSec.data);
    brandState.payload = parsed.payload;
    brandState.error = parsed.error;
    brandState.bindActual = contentBind(metas);
    brandState.bindingOk = parsed.payload !== null && parsed.payload.bind === brandState.bindActual;
    if (!(header.flags & FLAG_HAS_BRAND)) {
      brandState.error = brandState.error || '存在 BRND 但 header.flags 未置 FLAG_HAS_BRAND';
    }
  } else if (header.flags & FLAG_HAS_BRAND) {
    brandState.error = 'flags 声明 HAS_BRAND 但缺少 BRND section';
  }

  return new FourDGSContainer(header, sections, bytes, brandState);
}

/** 从 URL 直接加载（浏览器用） */
export async function load4DGS(url: string, options?: Parse4DGSOptions): Promise<FourDGSContainer> {
  const res = await fetch(url);
  if (!res.ok) throw new FourDGSFormatError(`加载 ${url} 失败：HTTP ${res.status}`);
  return parse4DGS(await res.arrayBuffer(), options);
}
