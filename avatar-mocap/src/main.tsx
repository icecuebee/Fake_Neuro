import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { CrashScreen } from "@/components/crash-screen";
import { SafeBoundary } from "@/components/safe-boundary";
import { installGlobalErrorReporting } from "@/lib/report-error";

// 任何没人接的异常都回传到本地服务，方便排查（不用打开浏览器控制台）
installGlobalErrorReporting();

const container = document.getElementById("root") ?? document.body;

createRoot(container).render(
  <StrictMode>
    <SafeBoundary label="app" fallback={(error) => <CrashScreen error={error} />}>
      <App />
    </SafeBoundary>
  </StrictMode>,
);
