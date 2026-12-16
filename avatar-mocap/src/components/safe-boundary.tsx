import { Component, type ErrorInfo, type ReactNode } from "react";

import { reportClientError } from "@/lib/report-error";

interface Props {
  children: ReactNode;
  /** 出错时显示什么：可以是一个元素，也可以是 (error) => 元素；不给就静默降级为 null */
  fallback?: ReactNode | ((error: Error) => ReactNode);
  /** 出错时额外做什么，比如关掉某个特效 */
  onError?: (error: Error) => void;
  label?: string;
}

interface State {
  error: Error | null;
}

/**
 * 局部兜底：某个部件（比如泛光特效）挂了，只损失它自己，不会把整个页面带走。
 */
export class SafeBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[SafeBoundary] ${this.props.label ?? ""}`, error, info.componentStack);
    reportClientError({
      kind: `react.${this.props.label ?? "unknown"}`,
      message: error.message,
      stack: error.stack ?? info.componentStack ?? undefined,
    });
    this.props.onError?.(error);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { fallback } = this.props;
    if (typeof fallback === "function") return fallback(error);
    return fallback ?? null;
  }
}
