# Presto DSH Plugins

Presto 的 DeepSeek Harness 插件聚合仓库。每个插件在 `plugins/<包名>/` 下独立维护版本、依赖、安装说明和测试；仓库根目录不是可安装的插件。

| 插件 | 功能 |
| --- | --- |
| [本机动效视频（dshm-inner-mg-video）](plugins/dshm-inner-mg-video/) | HarmonyOS DSHM 本机 Canvas2D 动画渲染，不依赖外部浏览器，可导出 4K60 H.264 MP4 短样。 |

新增插件时，在 `plugins/` 下建立独立目录，并在此索引登记其安装说明。DSHM 安装时应指定目标插件子目录，而不是仓库根目录。
