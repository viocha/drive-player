import { MP4, QTFF, CustomSource, EncodedPacketSink, Input, VideoSample } from "mediabunny";
import { createVideoByteReader } from "./video-byte-ranges";
import type { VideoMediaMetadata } from "./video-metadata";

// 共享容器索引和解码器，每次只解码一个可独立解码的关键帧。
export async function createKeyframeSource(src: string, size: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const controller = new AbortController();
  const input = new Input({ formats: [MP4, QTFF], source: new CustomSource({
    getSize: () => size, read: createVideoByteReader(src, size, controller.signal),
    prefetchProfile: "none", maxCacheSize: 8 * 1024 * 1024, dispose: () => controller.abort(),
  }) });
  let decoder: VideoDecoder | undefined;
  let frame: VideoFrame | undefined;
  let decoderError: DOMException | undefined;
  let disposed = false;
  const releaseDecoder = () => {
    if (decoder && decoder.state !== "closed") decoder.close();
    decoder = undefined;
    frame?.close(); frame = undefined;
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    input.dispose();
    releaseDecoder();
  };
  signal.addEventListener("abort", dispose, { once: true });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("视频没有可用轨道");
    signal.throwIfAborted();
    const packets = new EncodedPacketSink(track);
    const getDuration = async () => {
      const duration = await track.getDurationFromMetadata();
      if (!duration || !Number.isFinite(duration)) throw new Error("容器缺少可直接读取的时长索引");
      return duration;
    };
    // 元信息读取不依赖解码器，只有实际截图时才创建 WebCodecs 解码器。
    let decoderSetup: Promise<{ rotation: Awaited<ReturnType<typeof track.getRotation>>; flip: boolean }> | undefined;
    const setupDecoder = () => decoderSetup ??= (async () => {
      const config = await track.getDecoderConfig();
      if (!config || typeof VideoDecoder === "undefined" || !(await VideoDecoder.isConfigSupported(config)).supported) throw new Error("当前 WebView 不支持此视频的关键帧解码");
      const [rotation, flip] = await Promise.all([track.getRotation(), track.getFlip()]);
      signal.throwIfAborted();
      if (disposed) throw new Error("视频源已释放");
      decoder = new VideoDecoder({ output: output => { if (disposed) { output.close(); return; } frame?.close(); frame = output; }, error: error => { decoderError = error; } });
      decoder.configure(config);
      return { rotation, flip };
    })();
    return {
      dispose,
      releaseDecoder,
      getDuration,
      async getMetadata(): Promise<VideoMediaMetadata> {
        const [width, height, metrics] = await Promise.all([
          track.getCodedWidth(), track.getCodedHeight(), track.computeFrameRateMetrics({ targetPacketCount: 256 }),
        ]);
        signal.throwIfAborted();
        const frameRate = metrics.underlyingFrameRate;
        if (!(width > 0 && height > 0 && frameRate && Number.isFinite(frameRate) && frameRate > 0 && metrics.frameRateIsConstant && metrics.probedPacketCount >= 256)) {
          throw new Error("容器采样无法可靠确定固定帧率");
        }
        return { width, height, frameRate };
      },
      async read(requestedPosition: number) {
        signal.throwIfAborted();
        const { rotation, flip } = await setupDecoder();
        let packet = await packets.getKeyPacket(requestedPosition, { verifyKeyPackets: true }) ?? await packets.getFirstKeyPacket({ verifyKeyPackets: true });
        while (packet && packet.timestamp < 0) packet = await packets.getNextKeyPacket(packet, { verifyKeyPackets: true });
        if (!packet) throw new Error("视频没有可用关键帧");
        const keyPacket = packet;
        return {
          position: packet.timestamp,
          async draw(maxWidth?: number) {
            signal.throwIfAborted();
            decoder!.decode(keyPacket.toEncodedVideoChunk());
            await decoder!.flush();
            if (decoderError) throw decoderError;
            if (!frame) throw new Error("关键帧没有产生画面");
            const sample = new VideoSample(frame, { rotation, flip });
            const decodedFrame = frame; frame = undefined;
            try {
              signal.throwIfAborted();
              const canvas = document.createElement("canvas");
              canvas.width = maxWidth ? Math.min(maxWidth, sample.displayWidth) : sample.displayWidth;
              canvas.height = Math.max(1, Math.round(sample.displayHeight * canvas.width / sample.displayWidth));
              const context = canvas.getContext("2d");
              if (!context) throw new Error("无法创建截图画布");
              sample.draw(context, 0, 0, canvas.width, canvas.height);
              return canvas;
            } finally { sample.close(); decodedFrame.close(); }
          },
        };
      },
    };
  } catch (error) { dispose(); signal.throwIfAborted(); throw error; }
}
