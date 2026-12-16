const query = new URLSearchParams(location.search);
export const camera = query.get("cam") || "realsense";
export const depthMode = camera === "realsense" || camera === "astra";
export const legacy = query.get("sim") === "1" || query.get("legacy") === "1";
export const subtitles = query.get("lite") === "1";
