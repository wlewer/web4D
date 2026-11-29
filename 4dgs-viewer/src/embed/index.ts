/**
 * web4D 嵌入 SDK 出口
 * ================================================================
 *
 * 构建产物（`npm run build:sdk` → `dist-sdk/web4d-player.js`）是**单文件 ESM、零依赖**，
 * 宿主可以直接 `<script type="module">` 引，也可以 `npm i` 后 import。
 *
 * 三档接入方式（详见 docs/4DGS插件化与宿主嵌入-v1.0.md §2）：
 *   A. 只写一个标签：`<web4d-player src=... duration=... controls>`
 *   B. 用类拿完整控制权：`Web4DPlayer.create({...})`
 *   C. 只要协议：自己 postMessage，用 `./protocol` 的校验函数
 */

export {
  BRAND_ID,
  PROTOCOL_VERSION,
  NAMESPACE,
  ERROR_CODES,
  describeErrorCode,
  isErrorCode,
  validateHostCommand,
  validateViewerEvent,
  validateCapabilities,
  validateAssetInfo,
  normalizeTime,
  clampView,
  timeToSeconds,
  buildViewerUrl,
  isVersionCompatible,
  ACK_REQUIRED,
  isAckRequired,
  isFixKey,
  isRotationPreset,
  FIX_KEYS,
  ROTATION_PRESETS,
} from './protocol';

export type {
  ErrorCode,
  Capabilities,
  AssetInfo,
  FixKey,
  RotationPreset,
  HostCommand,
  ViewerEvent,
  Validation,
} from './protocol';

export { Web4DPlayer, Web4DError } from './host-sdk';
export type { PlayerState, AssetSpec, Web4DPlayerOptions, Web4DEvents } from './host-sdk';

export { Web4DPlayerElement, defineWeb4DPlayer } from './web4d-element';

/** 默认导出：`import Web4D from 'web4d-player'` 也能用（照顾 CommonJS 转 ESM 的宿主工具链） */
export { Web4DPlayer as default } from './host-sdk';
