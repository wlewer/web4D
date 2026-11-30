/**
 * .4dgs 自有容器加载器（v0.9.28 接线）。
 *
 * 背景：io/4dgs_container.ts（容器读写实现）与 tools/4dgs/ 导出器早已就绪，
 * verify/out 下有真实资产（native4d-wedding.4dgs 19MB / rocket-hq.4dgs 33MB），
 * 但加载链路从未接线 —— capabilities 声明了 '4dgs' 却读不进来，属「能力虚报」。
 * 本文件补上最后一环：容器 → 引擎 gaussianBuffer/shCoefsBuffer 契约 + 原生 4D 运动学。
 *
 * 缓冲布局对齐 splat_loader（唯一真源 = 引擎 preprocess shader 期望）：
 *   gaussianBuffer = f16 N×10：pos(3) + opacity(1) + cov6(6)
 *   shCoefsBuffer  = u32 N×24：word0 = f16(dc_r) | f16(dc_g)<<16，word1 = f16(dc_b)
 *   容器 COV6 直接给 6 协方差分量（免 buildCov）；SH0C 是 DC 系数，f16 位模式直拷
 *   （与 toMotionBin 同理：不做数值往返，避免精度损失）。
 *
 * 原生 4D：MOTN/MUT0/SGMT 三段经容器自带的 toMotionBin() 重组成引擎 motion.bin
 * 同款契约字节（每点 3×u32），web4d-boot 取 lastNative4D 直挂 pointCloud.setMotionBuffer，
 * 静态基准走 POS0（无需 ONNX 推理）。
 */
import { parse4DGS, FourDGSContainer, FourDGSFormatError } from './4dgs_container';
import { f32_to_f16 } from '../utils/half';
import { ILoader, LoadingOptions } from './index';
import { PLYGaussianData } from './GaussianData';

export interface Web4DNative4DAttachment {
  /** 引擎 motion.bin 契约字节（每点 3×u32 = 12 B，f16 位模式直拷） */
  motionBin: Uint8Array;
  /** 参与运动的点数（= 容器 numPoints） */
  points: number;
  /** 时间轴秒数（timeline section 若提供；宿主注入场景以 ?duration= 为准） */
  duration?: number;
}

const GAUSS_STRIDE = 10;
const WORDS_PER_POINT = 24;

export class FourDgsLoader implements ILoader<PLYGaussianData> {
  /** 最近一次解析出的原生 4D 附加数据（静态文件为 null）；boot 层直接读取 */
  lastNative4D: Web4DNative4DAttachment | null = null;

  async loadFile(file: File, options?: LoadingOptions): Promise<PLYGaussianData> {
    return this.loadBuffer(await file.arrayBuffer(), options, file.name);
  }

  async loadUrl(url: string, options?: LoadingOptions): Promise<PLYGaussianData> {
    const res = await fetch(url, { signal: options?.signal });
    if (!res.ok) throw new Error(`.4dgs 加载失败：HTTP ${res.status} ${url}`);
    return this.loadBuffer(await res.arrayBuffer(), options, url);
  }

  async loadBuffer(buffer: ArrayBuffer, options?: LoadingOptions, filename = 'model.4dgs'): Promise<PLYGaussianData> {
    const progress = (stage: string, p: number, msg?: string) =>
      options?.onProgress?.({ stage, progress: p, message: msg });

    progress('Parsing 4DGS', 0.1);
    let container: FourDGSContainer;
    try {
      container = await parse4DGS(buffer);
    } catch (e) {
      if (e instanceof FourDGSFormatError) throw new Error(`.4dgs 容器解析失败：${e.message}`);
      throw e;
    }

    const n: number = container.header.numPoints;
    if (!n || n <= 0) throw new Error('.4dgs 容器 numPoints 非法');

    const f32sec = (name: string, cols: number): Float32Array => {
      const s = container.get(name);
      if (!s) throw new Error(`.4dgs 缺少 ${name} section`);
      const expected = n * cols * 4;
      if (s.data.byteLength < expected) throw new Error(`.4dgs ${name} 字节数不足`);
      return new Float32Array(s.data.buffer, s.data.byteOffset, n * cols);
    };

    progress('Loading 4DGS sections', 0.4);
    const pos = f32sec('pos0', 3);
    const cov = f32sec('cov6', 6);
    const opac = f32sec('opacity', 1);
    const sh0 = container.float16('sh');          // f16 DC 系数 n×3

    const gaussHalf = new Uint16Array(n * GAUSS_STRIDE);
    const shPacked = new Uint32Array(n * WORDS_PER_POINT);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

    for (let i = 0; i < n; i++) {
      if (i % 20000 === 0) progress('Processing 4DGS points', 0.4 + 0.45 * (i / n));
      const i3 = i * 3, i6 = i * 6, g = i * GAUSS_STRIDE;
      const x = pos[i3], y = pos[i3 + 1], z = pos[i3 + 2];

      gaussHalf[g + 0] = f32_to_f16(x);
      gaussHalf[g + 1] = f32_to_f16(y);
      gaussHalf[g + 2] = f32_to_f16(z);
      gaussHalf[g + 3] = f32_to_f16(opac[i]);
      for (let k = 0; k < 6; k++) gaussHalf[g + 4 + k] = f32_to_f16(cov[i6 + k]);

      // SH DC：f16 位模式直拷（不做 f16→f32→f16 往返）
      const w = i * WORDS_PER_POINT;
      shPacked[w + 0] = sh0[i3] | (sh0[i3 + 1] << 16);
      shPacked[w + 1] = sh0[i3 + 2];

      if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
      if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
      if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
    }

    // 原生 4D 运动学：容器自带 toMotionBin()（逐字节对齐引擎 motion.bin 契约）
    this.lastNative4D = null;
    if (container.isDynamic) {
      progress('Repacking motion.bin', 0.9);
      const motionBin = container.toMotionBin();
      this.lastNative4D = { motionBin, points: n };
    }

    const center: [number, number, number] = [
      (min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2,
    ];

    return new PLYGaussianData({
      gaussianBuffer: gaussHalf.buffer,
      shCoefsBuffer: shPacked.buffer,
      numPoints: n,
      shDegree: 0,
      bbox: { min, max },
      center,
      up: null, // 坐标朝向由 web4d-boot 的 FIX_TABLE / 宿主参数校正
    });
  }

  canHandle(filename: string): boolean {
    return filename.toLowerCase().endsWith('.4dgs');
  }

  getSupportedExtensions(): string[] {
    return ['.4dgs'];
  }
}
