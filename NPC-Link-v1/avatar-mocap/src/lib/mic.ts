export function chooseMic(devices: MediaDeviceInfo[], id: string) {
  const physical = devices.filter(
    (d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications",
  );
  return (
    physical.find((d) => id && d.deviceId === id) ??
    physical.find((d) => /新\s*大\s*白/.test(d.label))
  );
}
export async function openMic(id: string, onList: (list: MediaDeviceInfo[]) => void) {
  const media = navigator.mediaDevices;
  const list = async () => (await media.enumerateDevices()).filter((d) => d.kind === "audioinput");
  const constraints = (device?: MediaDeviceInfo) => ({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      deviceId: device ? { exact: device.deviceId } : undefined,
    },
  });
  let stream = await media.getUserMedia(constraints(chooseMic(await list(), id)));
  try {
    const devices = await list();
    onList(
      devices.filter((d) => d.deviceId && !["default", "communications"].includes(d.deviceId)),
    );
    const chosen = chooseMic(devices, id);
    if (chosen && stream.getAudioTracks()[0].getSettings().deviceId !== chosen.deviceId) {
      stream.getTracks().forEach((t) => t.stop());
      stream = await media.getUserMedia(constraints(chosen));
    }
    return stream;
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
}
