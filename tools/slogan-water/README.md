# 首页粒子水流

本地启动 Vite 后打开 `/?water-debug`，在右上角打开网格或运行 7,000 格压测。压测预热 120 步，再记录连续 600 步中活跃单元数达到 7,000 的步骤。计时包含全部 9,520 个粒子和流体解算，绘制在计时区间之外。

`solver.c` 是 WebAssembly 解算器源码。用 Zig 0.13.0、Binaryen 123 和 Python 3 运行 `./tools/slogan-water/build.sh`，更新 Vite 使用的 WebAssembly 和 JavaScript 模块。生成器对压力数组的内存布局做了校验。若修改 C 源码后布局改变，应根据 Binaryen 的输出更新 `pressure.js.in` 的视图偏移。

`src/store/slogan-water/mask.txt` 保存现有橙色标语 SVG 的 280 × 138 二值采样。每行从左到右，每字节最低位在前，最后整体用 Base64 编码。采样使用 alpha ≥ 122，保留 9,520 个像素。
