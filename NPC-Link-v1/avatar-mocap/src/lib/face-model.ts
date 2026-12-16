import { observer } from "./observe";
export function startFaceModel(video: HTMLVideoElement) {
  let worker: Worker;
  let busy = true,
    stopped = false,
    last = -Infinity;
  const stop = () => {
    stopped = true;
    worker?.terminate();
    observer.scores = undefined;
    observer.modelStatus = "几何识别";
  };
  if (
    !window.Worker ||
    !window.OffscreenCanvas ||
    new URLSearchParams(location.search).get("face") === "basic"
  )
    return { sample: () => {}, stop };
  try {
    worker = new Worker(new URL("./face.worker.ts", import.meta.url));
  } catch {
    return { sample: () => {}, stop };
  }
  observer.modelStatus = "表情模型加载中";
  worker.onerror = stop;
  worker.onmessage = ({ data }) => {
    if (stopped) return;
    if (data.failed) {
      stop();
      return;
    }
    busy = false;
    observer.modelStatus = "表情模型就绪";
    if (data.ready) return;
    if (Object.keys(data.scores).length && performance.now() - data.at < 500) {
      observer.scores = { at: data.at, values: data.scores };
      observer.modelStatus = "表情模型运行中";
    } else observer.scores = undefined;
  };
  return {
    stop,
    sample(frame:HTMLCanvasElement|HTMLVideoElement=video) {
      const at = performance.now();
      if (stopped || busy || at - last < 125 || (frame===video && video.readyState < 2)) return;
      last = at;
      busy = true;
      void createImageBitmap(frame)
        .then((image) => {
          if (stopped) image.close();
          else worker.postMessage({ at, image }, [image]);
        })
        .catch(stop);
    },
  };
}
