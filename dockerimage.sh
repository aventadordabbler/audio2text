#!/usr/bin/env bash

set -Eeuo pipefail

IMAGE_NAME="${IMAGE_NAME:-registry.neuro.com/library/audio2text}"
ASCEND_IMAGE_NAME="${ASCEND_IMAGE_NAME:-${IMAGE_NAME}-ascend}"
DOCKER_BIN="${DOCKER_BIN:-docker}"
DOCKERFILE="${DOCKERFILE:-Dockerfile}"
ASCEND_DOCKERFILE="${ASCEND_DOCKERFILE:-Dockerfile.ascend}"
ASCEND_BASE_IMAGE="${ASCEND_BASE_IMAGE:-quay.io/ascend/cann:9.2.2-310p-ubuntu22.04-py3.12}"
ASCEND_CANN_ENV="${ASCEND_CANN_ENV:-/usr/local/Ascend/ascend-toolkit/set_env.sh}"
TORCH_NPU_PACKAGE="${TORCH_NPU_PACKAGE:-2.12.0.post3}"
HTTPS_PROXY="${HTTPS_PROXY:-http://172.21.240.1:7897}"

usage() {
    cat <<'EOF'
用法：
  ./dockerimage.sh [动作] <版本> [cuda|ascend]

动作：
  build       使用 docker buildx 构建镜像
  delete      按版本删除本地镜像
  push        推送镜像
  pull        拉取镜像

示例：
  ./dockerimage.sh build 1.2.2
  ./dockerimage.sh build 1.2.2 ascend
  ./dockerimage.sh delete 1.2.2
  ./dockerimage.sh delete 1.2.2 ascend
  ./dockerimage.sh push 1.2.2
  ./dockerimage.sh push 1.2.2 ascend
  ./dockerimage.sh pull 1.2.2
  ./dockerimage.sh pull 1.2.2 ascend

运行时默认使用 cuda。Ascend 构建使用 Dockerfile.ascend，镜像默认名为
IMAGE_NAME-ascend，标签仍使用传入版本。

可通过 IMAGE_NAME、ASCEND_IMAGE_NAME、DOCKER_BIN、DOCKERFILE、
ASCEND_DOCKERFILE、ASCEND_BASE_IMAGE、ASCEND_CANN_ENV 和
TORCH_NPU_PACKAGE 环境变量覆盖默认值。
不传动作时进入交互式选择。
EOF
}

die() {
    printf '错误：%s\n' "$*" >&2
    exit 1
}

check_docker() {
    command -v "$DOCKER_BIN" >/dev/null 2>&1 || die "找不到命令：$DOCKER_BIN"
}

validate_version() {
    local version=$1

    [[ "$version" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] \
        || die "版本标签无效：$version"
}

validate_variant() {
    case "$1" in
        cuda|ascend) return 0 ;;
        *) die "运行时必须是 cuda 或 ascend：$1" ;;
    esac
}

image_config() {
    local variant=$1

    validate_variant "$variant"
    if [[ "$variant" == ascend ]]; then
        IMAGE_REF="${ASCEND_IMAGE_NAME}:${VERSION}"
        BUILD_DOCKERFILE="$ASCEND_DOCKERFILE"
    else
        IMAGE_REF="${IMAGE_NAME}:${VERSION}"
        BUILD_DOCKERFILE="$DOCKERFILE"
    fi
}

run_action() {
    local action=$1
    local version=$2
    local variant=${3:-cuda}

    validate_version "$version"
    check_docker
    VERSION="$version"
    image_config "$variant"

    case "$action" in
        build)
            local -a build_args=(
                --build-arg
                "HTTPS_PROXY=${HTTPS_PROXY:-}"
            )
            if [[ "$variant" == ascend ]]; then
                build_args+=(
                    --build-arg ASCEND_BASE_IMAGE="$ASCEND_BASE_IMAGE"
                    --build-arg ASCEND_CANN_ENV="$ASCEND_CANN_ENV"
                    --build-arg TORCH_NPU_PACKAGE="$TORCH_NPU_PACKAGE"
                )
            fi
            "$DOCKER_BIN" buildx build \
                "${build_args[@]}" \
                --load \
                --tag "$IMAGE_REF" \
                --file "$BUILD_DOCKERFILE" \
                .
            ;;
        delete|remove|rm)
            "$DOCKER_BIN" image rm "$IMAGE_REF"
            ;;
        push)
            "$DOCKER_BIN" push "$IMAGE_REF"
            ;;
        pull)
            "$DOCKER_BIN" pull "$IMAGE_REF"
            ;;
        *)
            usage >&2
            die "不支持的动作：$action"
            ;;
    esac
}

choose_action() {
    local choice=""
    local action=""
    local version=""

    printf '%s\n' '请选择动作：'
    select choice in '构建镜像' '删除本地镜像' '推送镜像' '拉取镜像'; do
        case "$REPLY" in
            1) action=build; break ;;
            2) action=delete; break ;;
            3) action=push; break ;;
            4) action=pull; break ;;
            *) printf '%s\n' '请输入 1-4。' >&2 ;;
        esac
    done

    [[ -n "$action" ]] || die '未选择动作'
    if ! read -r -p '请输入版本：' version; then
        die '必须指定版本'
    fi
    [[ -n "$version" ]] || die '必须指定版本'
    local variant='cuda'
    if ! read -r -p '请输入运行时 [cuda/ascend，默认 cuda]：' variant; then
        die '必须指定运行时'
    fi
    variant=${variant:-cuda}
    run_action "$action" "$version" "$variant"
}

main() {
    cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

    if [[ $# -eq 0 ]]; then
        choose_action
        return
    fi

    case "$1" in
        -h|--help|help)
            usage
            ;;
        build|delete|remove|rm|push|pull)
            [[ $# -ge 2 && $# -le 3 ]] || die "动作 $1 必须指定版本，可选运行时为 cuda 或 ascend"
            [[ -n "$2" ]] || die "动作 $1 必须指定版本"
            run_action "$1" "$2" "${3:-cuda}"
            ;;
        *)
            usage >&2
            die "不支持的动作：$1"
            ;;
    esac
}

main "$@"
