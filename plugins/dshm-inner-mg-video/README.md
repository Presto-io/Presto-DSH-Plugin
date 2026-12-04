# dshm-inner-mg-video · 0.1.3

在 DSHM 的「设置 → 插件」输入 `github:Presto-io/Presto-DSH-Plugin#main&path:/plugins/dshm-inner-mg-video`。安装后按管理器提示重启或重新加载。可在插件设置停用；已经导出的视频不会自动删除。

旧路线需要 DSHM 原生 ArkWeb 控制桥，当前宿主未证实存在该接口。新路线是独立的 DSH Host 插件：Cordis 调度 Node Worker，以 CanvasKit CPU WASM 渲染 Canvas2D，以 H.264 WASM 封装无声 MP4。不启动浏览器、没有监听端口，不修改现用配置或插件版本豁免。它不是 ArkWeb 或原生右栏的实现。

## 插件调用

适配已核对的 DSH `0.2.3-alpha.3`、OpenHarmony arm64 Node 26。同一时刻最多一件作业，Worker 限时 1080p 为 120 秒、2160p 为 240 秒。当前仅接受内置样片及 `[from,to)` 整数范围 `0 <= from < to <= 180`。每帧用全局 `frameIndex / 60`，完成绘制后同步读出 RGBA 并编码。编码器在 WASM 内存中暂存压缩后的 MP4；不是任意长度流式方案。Worker 隔离任务执行和生命周期，不是给不可信脚本用的安全沙箱。作业状态仅留在本次宿主进程，保留最近 32 项；输出文件不会自动删除。

- `local_video_start`: `{"from":0,"to":180}` → `jobId`。
- 4K：`local_video_start` 传 `{"from":0,"to":180,"resolution":"2160p"}`。直接以 3840×2160 绘制，导出 60 fps H.264 MP4；默认仍为 1080p。
- AAC 同步样例：`local_video_start` 传 `{"from":0,"to":180,"audio":"sync-demo"}`。只支持完整的 1080p 内置样片和三个程序生成的同步音，不接受音频文件、URL 或脚本。省略 `audio` 时仍输出无声视频；启用需有 `@ffmpeg/core` WASM，缺失时报告作业失败。
- `local_video_status`: `{"jobId":"…"}` → 进度、错误或成功文件路径；成功后同目录有带 RGBA 哈希的清单。
- `local_video_stop`: `{"jobId":"…"}` → 发出取消请求，再查询最终状态；已经开始提交的输出仍可能完成。

## 隔离复验

同目录已有测试时暂存的依赖在 `deps/`。源码包不捆绑依赖；在有标准 npm CLI 的隔离目录解压后用 `npm install --ignore-scripts`，另用 `npm install --no-save --ignore-scripts @ffmpeg/core@0.12.10` 装验证器依赖。不要把手机端 DSHM 的 npm/pnpm 安装队列当作这个命令：它可能修改现用 profile。不要在正式 profile 启用此包。

```sh
node render.mjs sample.mp4 0 180
node verify.mjs sample.mp4 0 180
node render.mjs part-a.mp4 0 90
node render.mjs part-b.mp4 90 180
node verify.mjs part-a.mp4 0 90
node verify.mjs part-b.mp4 90 180
node render.mjs repeat-a.mp4 90 91
node render.mjs repeat-b.mp4 90 91
node verify.mjs repeat-a.mp4 90 91
node verify.mjs repeat-b.mp4 90 91
LOCAL_VIDEO_FULL_TEST=1 DSH_CORE_CHECKOUT=/path/to/running-dsh-core node --test plugin.test.mjs
```

解码校验检查每帧全局帧号、分辨率、时长及帧率；两份单帧的 `firstDecodedRgbSha256` 应一致。整段与两段的**编码前** RGBA 哈希应逐项一致；不同编码上下文的有损解码像素不要求逐字节相同。

### 原生 4K60 短样（独立 CLI）

```sh
node --permission --allow-fs-read='*' --allow-fs-write='*' render.mjs sample-4k60.mp4 0 180 2160p
node --permission --allow-fs-read='*' verify.mjs sample-4k60.mp4 0 180 markers - 2160p
```

该命令以 3840×2160 直接绘制并编码 H.264，不放大 1080p。也可以在隔离 Cordis 宿主复验工具入口；`DSH_CORE_CHECKOUT` 指向可读取的 DSH 核心目录：

```sh
DSH_CORE_CHECKOUT=/path/to/dsh-core node --permission --allow-worker --allow-fs-read='*' --allow-fs-write='*' verify-no-browser.mjs 2160p
```

这条命令不测试应用正式安装器，文件权限用于复验脚本读核心和写测试目录。H.265 的 `libx265` 虽显示在暂存的 WASM 编码器列表里，实测到限时未产出，不作为可用能力。

### Fold S 代表镜头（独立 CLI）

需同级的 `matebook-fold-s` 源码和本地中文字体。复用原工程第一幕的背景和主体绘制，不改旧工程。以 Noto Sans Mono CJK SC 代替原浏览器字体，省略不兼容的 Canvas 平铺颗粒，不做像素等价承诺。

```sh
node --permission --allow-fs-read='*' --allow-fs-write='*' fold-shot.mjs fold.mp4 /path/to/NotoSansMonoCJKsc-Regular.otf 90 270
node --permission --allow-fs-read='*' --allow-fs-write='*' verify.mjs fold.mp4 90 270 frames fold.png
```

范围 `[90,270)` 对应原片 1.5–4.5 秒。真机独立解码确认 180 帧、1920×1080、60 fps、3 秒；缩略帧像素各不相同。原镜头没有叠加帧号，此项不等同于逐帧读回全局标记。

如需试装，先建立独立开发 profile，再通过其支持的 npm registry/GitHub 包入口提供此 bundle；尚未验证正式安装器可直接消费本地 tarball。禁用/卸载在该 profile 操作，或停止隔离的 Node 测试。作业文件可按清单定位并由用户清理。

### 标准加载器复验（临时 profile）

在新目录创建 `package.json`，写入 `{"name":"isolated-local-video-proof","private":true,"dsh":{"profile":{"bundles":["dshm-inner-mg-video"]}}}`。将源码包解压到该目录的 `node_modules/dshm-inner-mg-video`，并将锁定版本的 CanvasKit 和 H.264 包放在同级的 `node_modules`。无需调用当前应用的安装队列。

```sh
DSH_CORE_CHECKOUT=/path/to/dsh-core node --permission --allow-worker --allow-fs-read='*' --allow-fs-write=/path/to/fresh-profile verify-profile.mjs /path/to/fresh-profile aac
```

将 `@ffmpeg/core@0.12.10` 解压到临时 profile 的 `node_modules/@ffmpeg/core`；两个模式均用它解码，`aac` 模式还用它封装音轨。验证器从源码包的解压目录加载，不使用开发目录中的暂存依赖。

复验使用设备上实际的 `dsh-app-boot`，从 profile 解析 bundle、执行版本检查、应用 patch 并挂载工具。`aac` 验收 3 秒 1080p60 带声样片及三处同步点；将最后一个参数改为 `4k` 可验收 3 秒无声 4K60。每次使用新的临时 profile：脚本会创建 `fixture.yml` 和 `output/`，不会启动完整 DSHM GUI，也不验证设置页安装队列。

### AAC 同步短样（独立 CLI）

```sh
node --permission --allow-fs-read='*' --allow-fs-write='*' sync-sample.mjs sample.mp4 sample-with-audio.mp4
node --permission --allow-fs-read='*' verify.mjs sample-with-audio.mp4 0 180
```

输入为上面渲染的 3 秒、180 帧内置样片。脚本保留 H.264 视频码流，生成 48 kHz 立体声 AAC。以解码后的第 32、96、160 帧时间戳和音频振幅门限越过时刻对照，真机三点差均小于 1 毫秒。这不是播放器或外放延迟测试。

也可用 `verify-no-browser.mjs 1080p sync-demo` 从隔离插件生成带声样片，再用 `sync-sample.mjs INPUT.mp4 --verify` 验证它的 AAC 音轨，不重新封装。

## 边界

聊天工具仅支持内置 Canvas2D 场景与可选的固定同步音轨。Fold S 代表镜头仍由独立 CLI 驱动；没有接入外部配乐、旁白或任意项目。现有 HTML/DOM/WebGL、Remotion 和 HyperFrames 不可直接替换后端。未验证应用后台/恢复、正式安装器加载、原生 ArkWeb 右栏。无浏览器不等于应用退到后台仍能运行。
