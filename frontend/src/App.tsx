import { useEffect } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import AppLayout from "@/layout/AppLayout";
import Dashboard from "@/pages/Dashboard";
import Studio from "@/pages/Studio";
import Pipeline from "@/pages/Pipeline";
import Player from "@/pages/Player";
import TechRegistry from "@/pages/TechRegistry";
import ServiceMap from "@/pages/ServiceMap";
import Real4DGS from "@/pages/Real4DGS";
import Wall from "@/pages/Wall";
import { useAppStore } from "@/store/useAppStore";

export default function App() {
  const loadProjects = useAppStore((s) => s.loadProjects);
  const loadTasks = useAppStore((s) => s.loadTasks);

  useEffect(() => {
    loadProjects();
    loadTasks();
    const t = setInterval(loadTasks, 4000);
    return () => clearInterval(t);
  }, [loadProjects, loadTasks]);

  return (
    <AppLayout>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/studio" element={<Studio />} />
        <Route path="/pipeline" element={<Pipeline />} />
        <Route path="/player" element={<Player />} />
        <Route path="/real4dgs" element={<Real4DGS />} />
        <Route path="/wall" element={<Wall />} />
        <Route path="/registry" element={<TechRegistry />} />
        <Route path="/services" element={<ServiceMap />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppLayout>
  );
}
