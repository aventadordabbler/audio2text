# Audio2Text 离线部署手册

本手册适用于 Audio2Text 1.2.2。拿到离线包后，按下面 5 步部署和验收。在部署服务器上，进入 `compose.yaml` 所在目录执行命令。

按需查阅附录 A [制作离线镜像包](#附录-a-制作离线镜像包)、附录 B [使用昇腾设备](#附录-b-用昇腾-npu-区分说话人) 和附录 C [环境变量速查](#附录-c-环境变量速查)。

## 1. 确认这台服务器要运行哪些服务

`app` 提供会议网页和后台服务。`asr` 把语音转成文字，`llm` 根据文字生成阶段总结和会议纪要。已有可用的模型服务时，记下它的 API 地址、模型名称和所需的 API Key。

| 现场已有的模型服务 | 本机要导入的镜像包 | 第 3 步中 `COMPOSE_PROFILES` 的值 |
| --- | --- | --- |
| 转写和纪要都有 | 应用包 `audio2text-1.2.2.tar` | `app` |
| 只有纪要 | 应用包和 `qwen3-asr.tar` | `app,asr` |
| 只有转写 | 应用包和 `llm.tar` | `app,llm` |
| 都没有 | 应用包、`qwen3-asr.tar` 和 `llm.tar` | `app,asr,llm` |

**默认部署需要 NVIDIA GPU。** 即使只启动 `app`，当前 `compose.yaml` 也要求 Docker 能调用 GPU。使用昇腾设备时，先按附录 B 调整镜像和设备映射。

~~~bash
docker compose version
uname -m
nvidia-smi  # 仅在 NVIDIA 服务器上执行
~~~

确认能看到 Compose 版本和显卡列表。`uname -m` 输出 `aarch64` 表示 ARM64，`x86_64` 表示 AMD64。本文示例中的大语言模型镜像适用于 ARM64。在 AMD64 服务器上部署该服务时，需换用匹配的镜像，并在第 3 步填写实际镜像名。

## 2. 放好证书和模型，导入镜像

把 `compose.yaml` 和选定的镜像包放在同一个目录。以这个目录为起点，按下表单独复制证书和模型文件。

| 什么时候需要 | 放在服务器上的位置 | 放什么 |
| --- | --- | --- |
| 所有环境 | `data/certs/` | HTTPS 证书 `server.crt` 和私钥 `server.key` |
| 选择“Qwen 前缀续写” | `data/tokenizers/qwen/` | 对应模型的 `tokenizer.json`，或配套的 `tokenizer_config.json`、`vocab.json` 和 `merges.txt`。外接服务也需要这些文件 |
| 本机启动 `asr` | `models/qwen3-asr-1.7b/` | Qwen3-ASR 模型权重和配置文件 |
| 本机启动 `llm` | `models/llm/` | 大语言模型权重和配置文件 |
| 需要区分说话人 | `models/diarization/` | `campplus/campplus_cn_en_common.pt` 和 `fsmn/` 下的 `config.yaml`、`model.pt`、`am.mvn` |
| 需要区分说话人 | `models/pyannote/segmentation-3.0/` | `pytorch_model.bin` |

证书中的备用名称（SAN）应包含用户实际访问的域名或 IP。使用内部签发的证书时，让用户设备信任签发机构。

**保留整个 `data/` 目录。** 它映射到容器的 `/app/data`，存放数据库、模型密钥、录音、转写和纪要。更新现有环境时沿用原目录，限制无关账号访问。

先导入应用镜像。使用昇腾设备时，改用附录 B 中的应用包。

~~~bash
docker load -i audio2text-1.2.2.tar
~~~

如果第 1 步还选了本机模型，执行对应的导入命令。

~~~bash
# 本机负责转写时执行
docker load -i qwen3-asr.tar
# 本机负责生成纪要时执行
docker load -i llm.tar
~~~

记下每条命令输出的镜像名和标签。使用 containerd 的环境可用 `nerdctl load -i` 导入，后续使用对应的 Compose 命令。

## 3. 配置本机服务和端口

在 `compose.yaml` 所在目录新建 `.env`。已有文件时只修改对应的行。下面的示例在本机运行三个服务。按第 1 步填写 `COMPOSE_PROFILES`，外接模型可省略对应的配置段。

~~~dotenv
COMPOSE_PROFILES=app,asr,llm
APP_BIND_ADDRESS=0.0.0.0
APP_PORT=9000
DIARIZATION_MODEL_DIR=./models/diarization
DIARIZATION_SEGMENTATION_DIR=./models/pyannote/segmentation-3.0

# 本机转写服务
VLLM_IMAGE=registry.neuro.com/library/qwenllm-qwen3-asr:latest
VLLM_BIND_ADDRESS=127.0.0.1
VLLM_PORT=8010
VLLM_GPU_MEMORY_UTILIZATION=0.3
VLLM_MAX_MODEL_LEN=32768

# 本机纪要服务
LLM_VLLM_IMAGE=registry.neuro.com/vllm/vllm-openai:v0.30.0-aarch64-cu129
LLM_VLLM_BIND_ADDRESS=127.0.0.1
LLM_VLLM_PORT=8002
LLM_VLLM_GPU_MEMORY_UTILIZATION=0.6
~~~

- **目录写法**　如果沿用 `.env.example`，把 `DIARIZATION_MODEL_DIR` 和 `DIARIZATION_SEGMENTATION_DIR` 改成以 `./` 开头的路径或绝对路径。写成 `models/diarization` 时，Compose 会把它当作数据卷并报 `undefined volume`。
- **镜像标签**　按本机导入的完整镜像名填写 `VLLM_IMAGE` 和 `LLM_VLLM_IMAGE`。注意模板中的 `vllm/vllm-openai:latest` 与示例离线包标签不同。应用镜像由 `compose.yaml` 中的 `services.app.image` 指定。
- **端口**　示例通过 `9000` 端口提供网页，两个模型的检查端口仅限本机访问。
- **显存**　示例中两个模型共用一张 GPU，转写和纪要的显存使用比例分别设为 30% 和 60%。请根据模型大小和实际显存调整，给说话人识别预留空间。

## 4. 检查配置并启动

~~~bash
docker compose config --quiet
docker compose config --services
docker compose config --images
docker image ls
~~~

`config --quiet` 成功时没有输出。`config --services` 应列出第 1 步选定的服务。`config --images` 列出的每个镜像都应能在 `docker image ls` 中找到，名称和标签都要相符。如果应用镜像只有名称不同，确认版本和架构一致后，可按附录 A 补上标签。

首次部署时，先将访问范围限制在运维人员使用的网络，完成第 5 步的管理员密码设置后再向用户开放。执行以下命令时，Docker 只使用本地镜像。

~~~bash
docker compose up -d --pull never
docker compose ps -a
~~~

`app` 应处于运行状态。模型加载时可能显示 `starting`，等本机模型服务显示 `healthy` 后，在服务器上检查已启动的服务。如果改过监听地址、端口或模型名称，按实际值核对。

| 服务 | 检查命令 | 预期结果 |
| --- | --- | --- |
| 应用 | `curl -kfsS https://127.0.0.1:9000/health` | 返回 `{"status":"ok"}` |
| 转写 | `curl -fsS http://127.0.0.1:8010/v1/models` | 返回的 `data` 中有模型 ID `qwen3-asr-1.7b` |
| 纪要 | `curl -fsS http://127.0.0.1:8002/v1/models` | 返回的 `data` 中有模型 ID `local-llm` |

`-k` 会跳过证书校验，仅用于本机检查。若容器反复退出或模型一直未就绪，用 `docker compose logs --tail 100 app` 查看最近的日志。检查模型时把 `app` 换成 `asr` 或 `llm`。

## 5. 登录网页，接通模型并验收

用浏览器打开 `https://服务器域名或IP:9000`，端口使用 `APP_PORT` 的值。确认登录页正常显示且浏览器信任证书。

首次使用新数据库时，账号填 `admin`，密码留空。登录后按提示设置 8 至 128 个字符的新密码。沿用原数据库时，使用原管理员密码。

只有系统管理员能查看、测试和保存“模型配置”。在左侧打开该页面，分别填写两个页签。下表适用于同一套 Compose 启动的本机服务。

| 页签 | 第 4 步服务器检查用的端口 | 网页中填写的 API 地址 | 模型名称 |
| --- | --- | --- | --- |
| ASR 模型 | `8010` | `http://asr:8001/v1` | `qwen3-asr-1.7b` |
| 大语言模型 | `8002` | `http://llm:8002/v1` | `local-llm` |

应用容器通过服务名 `asr` 和 `llm` 连接模型。这里若填 `127.0.0.1`，请求会发回应用容器自己。模型名称要与第 4 步返回的模型 ID 完全一致。

使用外部模型时，填写应用容器能访问的 API 地址（例如 `https://asr.example.com/v1`）和服务方提供的模型 ID。需要鉴权时填写 API Key。

在“ASR 模型”中选择识别方式。本文的 Qwen3-ASR 服务选“Qwen 前缀续写”。使用标准音频转写接口时选“文件转写（兼容模式）”，可省略分词器。

在两个页签分别点击“测试连通性”，看到“连接成功”后点击“保存配置”。这一步会读取模型列表，检查服务地址、访问权限和模型名称。再用下面的步骤验证实际转写和纪要生成。

### 用一段录音验收

1. **转写**　在“会议管理”中点击“创建会议”，选择“导入音频（WAV/MP3）”，上传一段有清晰人声的测试录音。等页面显示“导入处理完成”，核对转写文字。需要区分说话人时，用两人轮流发言的录音核对标注。
2. **纪要**　打开“会议纪要”，点击“生成纪要”，选择完整会议转写并确认。生成后重新打开会议，检查纪要是否已保存。
3. **实时录音**　如果现场要用麦克风，再创建一场实时录音会议。允许麦克风权限，确认说话后出现转写，并能正常结束会议。

若外部模型测试连接成功，实际使用却失败，请与服务方核对接口。连通性测试用的是 `GET /v1/models`。文件转写（`transcription`）使用 `POST /v1/audio/transcriptions`。大语言模型和 Qwen 前缀续写（`qwen_streaming`）使用 `POST /v1/chat/completions`，后者还需支持音频输入和前缀续写。

## 附录 A 制作离线镜像包

在已有镜像的机器上按需导出。核对目标服务器的 CPU 架构和显卡驱动时，注意默认应用镜像使用 CUDA 13.0 版 PyTorch。只部署 `app` 时，执行第一条即可。

~~~bash
docker save -o audio2text-1.2.2.tar registry.neuro.com/library/audio2text:1.2.2
docker save -o qwen3-asr.tar registry.neuro.com/library/qwenllm-qwen3-asr:latest
docker save -o llm.tar registry.neuro.com/vllm/vllm-openai:v0.30.0-aarch64-cu129
~~~

随包提供 `compose.yaml`、`.env.example` 和第 2 步需要的文件。检查镜像架构时，可把下面的镜像名替换为实际名称。若导入的同一版应用镜像名称不同，把 `IMAGE_NAME:TAG` 换成导入时显示的名称再执行第二条。

~~~bash
docker image inspect --format '{{.Architecture}}' registry.neuro.com/library/audio2text:1.2.2
docker tag IMAGE_NAME:TAG registry.neuro.com/library/audio2text:1.2.2
~~~

## 附录 B 用昇腾 NPU 区分说话人

以下调整只针对 `app`。随项目提供的 `asr`、`llm` 服务仍使用 NVIDIA GPU。只有昇腾设备时，在第 3 步选 `COMPOSE_PROFILES=app`，在第 5 步接入已有的转写和纪要服务。

1. 准备与芯片、驱动和固件匹配的昇腾应用镜像。已有镜像可直接导出。需要制作镜像时，在构建机的项目根目录运行 `./dockerimage.sh build 1.2.2 ascend`。脚本使用 `Dockerfile.ascend`，默认面向 310P（CANN 9.2.2，`torch_npu` 2.12.0.post3）。其他芯片需调整 `ASCEND_BASE_IMAGE` 并核对 `TORCH_NPU_PACKAGE`。[昇腾版本兼容表](https://github.com/Ascend/pytorch/blob/master/COMPATIBILITY.en.md)
2. 第 2 步用昇腾应用包替换默认应用包。将 `compose.yaml` 中的 `services.app.image` 改为 `registry.neuro.com/library/audio2text-ascend:1.2.2`，并在 `.env` 中设置 `DIARIZATION_DEVICE=npu`。
3. 移除 `app` 下的 NVIDIA 设备预留配置（`deploy.resources.reservations.devices`），按服务器型号映射实际的 NPU 设备、管理设备（如 `/dev/davinci_manager`、`/dev/devmm_svm`、`/dev/hisi_hdc`）和驱动目录 `/usr/local/Ascend/driver`。镜像启动时会加载 CANN 环境。[昇腾容器设备映射说明](https://github.com/Ascend/cann-container-image)

~~~bash
# 打包机
docker save -o audio2text-ascend-1.2.2.tar registry.neuro.com/library/audio2text-ascend:1.2.2
# 部署服务器
docker load -i audio2text-ascend-1.2.2.tar
~~~

按第 4 步启动后，在应用容器中检查设备。输出应为 `True`，再用第 5 步的录音验收说话人标注。

~~~bash
docker compose exec app bash -lc 'source "$ASCEND_CANN_ENV" && /app/.venv/bin/python -c "import torch, torch_npu; print(torch.npu.is_available())"'
~~~

## 附录 C 环境变量速查

“Compose 默认值”指未设置变量时 `compose.yaml` 使用的值。将第 3 步的示例或模板内容写入 `.env` 后，填写的值会覆盖这些默认值。例如，模板把单次说话人识别超时设为 120 秒，会后校正超时设为 1800 秒。修改 `.env` 后，重新执行第 4 步的检查和启动命令，使新配置生效。

### 应用和转写

| 变量 | Compose 默认值 | 用途 |
| --- | --- | --- |
| COMPOSE_PROFILES | 空 | 选择要启动的服务。服务组合见第 1 步 |
| APP_BIND_ADDRESS | 0.0.0.0 | 应用监听的服务器地址。填 `127.0.0.1` 时仅本机可访问 |
| APP_PORT | 9000 | 用户访问的 HTTPS 端口，映射到容器的 8000。实时录音通过同一端口使用 WSS |
| DATA_DIR | /app/data/archives | Compose 固定的容器数据目录，对应服务器的 `data/archives/`。直接运行应用时默认为 `data/archives` |
| ASR_TOKENIZER | /app/data/tokenizers/qwen | Qwen 前缀续写所用的分词器路径，填容器内的路径 |
| ASR_WINDOW_SECONDS | 5 | 实时转写每次读取的音频时长，单位为秒 |
| ASR_STRIDE_SECONDS | 2 | 每隔多少秒推进一次转写，不能超过上面的窗口长度 |
| ASR_OFFLINE_FULL_FILE_SECONDS | 60 | 不超过此时长的导入音频可整段发送，单位为秒 |

### 说话人识别

| 变量 | Compose 默认值 | 用途 |
| --- | --- | --- |
| DIARIZATION_MODEL_DIR | `./models/diarization` | 服务器上的说话人模型目录，挂载到 `/app/models/diarization` |
| DIARIZATION_SEGMENTATION_DIR | `./models/pyannote/segmentation-3.0` | 服务器上的语音分割模型目录，挂载到 `/app/models/pyannote/segmentation-3.0` |
| DIARIZATION_DEVICE | auto | 自动选择时先检查 CUDA，再检查昇腾 NPU。也可指定 `cuda` 或 `npu` |
| DIARIZATION_MAX_WORKERS | 2 | 最多同时运行的识别进程数。直接运行应用时默认 8 |
| DIARIZATION_WORKER_IDLE_TIMEOUT_SECONDS | 30 | 进程空闲多少秒后释放模型，填 0 立即释放 |
| DIARIZATION_THREADS | 2 | 每个识别进程使用的线程数 |
| DIARIZATION_BATCH_SIZE | 32 | 离线识别每批处理的音频片段数 |
| DIARIZATION_TIMEOUT_SECONDS | 600 | 单次识别请求超时秒数。直接运行应用时默认 120 |
| DIARIZATION_FINAL_TIMEOUT_SECONDS | 空 | 会后校正超时秒数，留空时按录音时长计算 |

### 本机模型服务

| 变量 | Compose 默认值 | 用途 |
| --- | --- | --- |
| VLLM_IMAGE | registry.neuro.com/library/qwenllm-qwen3-asr:latest | 转写镜像名和标签 |
| VLLM_MODEL | qwen3-asr-1.7b | 网页中填写的转写模型名称 |
| VLLM_MODEL_PATH | /models/qwen3-asr-1.7b | 容器内路径，服务器的 `./models/` 映射到 `/models/` |
| VLLM_BIND_ADDRESS | 0.0.0.0 | 转写服务在服务器上监听的地址 |
| VLLM_PORT | 8010 | 转写服务的服务器端口，映射到容器的 8001 |
| VLLM_GPU_MEMORY_UTILIZATION | 0.8 | 转写服务使用的显存比例。模板为 0.3 |
| VLLM_MAX_MODEL_LEN | 16384 | 转写模型的最大上下文长度，单位为 token。模板为 32768 |
| LLM_VLLM_IMAGE | registry.neuro.com/vllm/vllm-openai:v0.30.0-aarch64-cu129 | 大语言模型镜像名和标签 |
| LLM_VLLM_MODEL_DIR | `./models/llm` | 服务器上的大语言模型目录 |
| LLM_VLLM_MODEL_PATH | /models/llm | 上述目录挂载到容器内的位置 |
| LLM_VLLM_MODEL | local-llm | 网页中填写的大语言模型名称 |
| LLM_VLLM_BIND_ADDRESS | 0.0.0.0 | 纪要服务在服务器上监听的地址。模板为 `127.0.0.1` |
| LLM_VLLM_PORT | 8002 | 纪要服务的服务器端口，映射到容器的 8002 |
| LLM_VLLM_GPU_MEMORY_UTILIZATION | 0.6 | 纪要服务使用的显存比例 |
| LLM_VLLM_MAX_MODEL_LEN | 32768 | 大语言模型的最大上下文长度，单位为 token |

### 需要额外传入应用容器的参数

直接运行应用时，下面的参数可写在 `.env` 中。使用当前 Compose 文件时，需在 `services.app.environment` 下增加对应配置。例如，将同时处理的导入任务数改为 1，可在该处增加一行 `AUDIO_IMPORT_WORKERS: "1"`，再按第 4 步重新启动应用。

| 变量 | 应用默认值 | 用途 |
| --- | --- | --- |
| APP_NAME | 会议助手 | 应用名称 |
| DATABASE_PATH | 数据目录下的 `meetings.sqlite3` | 数据库文件路径。默认部署时位于服务器的 `data/archives/meetings.sqlite3` |
| AUDIO_IMPORT_MAX_BYTES | 4294967296 | 单个音频文件的大小上限，单位为字节，相当于 4 GiB |
| AUDIO_IMPORT_MAX_SECONDS | 28800 | 导入音频总时长上限，单位为秒，相当于 8 小时 |
| AUDIO_IMPORT_WORKERS | 2 | 同时处理的导入任务数 |
| AUDIO_IMPORT_DECODE_TIMEOUT_SECONDS | 600 | 导入音频解码超时秒数 |
| VOICEPRINT_MAX_BYTES | 104857600 | 声纹样本大小上限，单位为字节，相当于 100 MiB |
| VOICEPRINT_MAX_SECONDS | 120 | 声纹样本时长上限，单位为秒 |
| VOICEPRINT_DECODE_TIMEOUT_SECONDS | 120 | 声纹样本解码超时秒数 |
