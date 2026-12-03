import { Navigate, Route, Routes } from "react-router-dom";
import AppLayout from "@/layout/AppLayout";
import Wall from "@/pages/Wall";
import Player from "@/pages/Player";
import Real4DGS from "@/pages/Real4DGS";
import Submit4D from "@/pages/Submit4D";
import Lab from "@/pages/Lab";
import TechRegistry from "@/pages/TechRegistry";
import DocEngine from "@/pages/DocEngine";
import DocFormat from "@/pages/DocFormat";

export default function App() {
  return (
    <AppLayout>
      <Routes>
        {/* 作品墙是主线入口：真实 4DGS 模型一屏可达 */}
        <Route path="/" element={<Navigate to="/wall" replace />} />
        <Route path="/wall" element={<Wall />} />
        <Route path="/player" element={<Player />} />
        <Route path="/real4dgs" element={<Real4DGS />} />
        <Route path="/submit" element={<Submit4D />} />
        <Route path="/lab" element={<Lab />} />
        {/* 技术台账：18 个研究模块 + 版本修复痕迹（资料组，非主线） */}
        <Route path="/registry" element={<TechRegistry />} />
        <Route path="/docs/engine" element={<DocEngine />} />
        <Route path="/docs/format" element={<DocFormat />} />
        {/* 已移出菜单的旧路由：重定向，避免书签 404 */}
        <Route path="/studio" element={<Navigate to="/wall" replace />} />
        <Route path="/pipeline" element={<Navigate to="/wall" replace />} />
        <Route path="/services" element={<Navigate to="/wall" replace />} />
        <Route path="*" element={<Navigate to="/wall" replace />} />
      </Routes>
    </AppLayout>
  );
}
