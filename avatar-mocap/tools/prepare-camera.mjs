import { mkdirSync, copyFileSync, readdirSync } from "node:fs";
const wasm = "node_modules/@mediapipe/tasks-vision/wasm";
mkdirSync("public/face-wasm", { recursive: true });
for (const file of readdirSync(wasm)) copyFileSync(wasm + "/" + file, "public/face-wasm/" + file);
const dir = "node_modules/@mediapipe/holistic";
mkdirSync("public/holistic", { recursive: true });
for (const file of readdirSync(dir)) {
  if (/^(holistic_solution_.*|holistic\.binarypb|pose_landmark_full\.tflite)$/.test(file))
    copyFileSync(dir + "/" + file, "public/holistic/" + file);
}
