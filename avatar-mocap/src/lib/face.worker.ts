import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
const send = (data: unknown) => self.postMessage(data);
async function start() {
  const files = await FilesetResolver.forVisionTasks(location.origin + "/face-wasm");
  const model = await FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: location.origin + "/face_landmarker.task", delegate: "CPU" },
    canvas: new OffscreenCanvas(1, 1),
    outputFaceBlendshapes: true,
    runningMode: "VIDEO",
    numFaces: 1,
  });
  self.onmessage = ({ data }: { data: { image: ImageBitmap; at: number } }) => {
    try {
      const result = model.detectForVideo(data.image, data.at);
      const categories = result.faceBlendshapes[0]?.categories ?? [];
      send({
        at: data.at,
        scores: Object.fromEntries(categories.map((c) => [c.categoryName, c.score])),
      });
    } catch {
      send({ failed: true });
    } finally {
      data.image.close();
    }
  };
  send({ ready: true });
}
void start().catch(() => send({ failed: true }));
