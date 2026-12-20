// 默认保留原测试的跨平台软件渲染。Windows 本机可选择 Direct3D，避免截图占满 CPU。
export const graphicsArgs = process.platform === 'win32' && process.env.NPC_TEST_GPU === '1'
  ? ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
