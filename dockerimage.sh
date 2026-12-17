#!/usr/bin/env bash

set -Eeuo pipefail

IMAGE_NAME="${IMAGE_NAME:-registry.neuro.com/library/audio2text}"
DOCKER_BIN="${DOCKER_BIN:-docker}"
DOCKERFILE="${DOCKERFILE:-Dockerfile}"
HTTPS_PROXY="${HTTPS_PROXY:-http://172.21.240.1:7897}"

usage() {
    cat <<'EOF'
用法：
  ./dockerimage.sh [动作] <版本>

动作：
  build       使用 docker buildx 构建镜像
  delete      按版本删除本地镜像
  push        推送镜像
  pull        拉取镜像

示例：
  ./dockerimage.sh build 1.2.0
  ./dockerimage.sh delete 1.2.0
  ./dockerimage.sh push 1.2.0
  ./dockerimage.sh pull 1.2.0

可通过 IMAGE_NAME、DOCKER_BIN 和 DOCKERFILE 环境变量覆盖默认值。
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

run_action() {
    local action=$1
    local version=$2
    local image_ref="${IMAGE_NAME}:${version}"

    validate_version "$version"
    check_docker

    case "$action" in
        build)
            "$DOCKER_BIN" buildx build \
                --build-arg HTTPS_PROXY="${HTTPS_PROXY:-}" \
                --load \
                --tag "$image_ref" \
                --file "$DOCKERFILE" \
                .
            ;;
        delete|remove|rm)
            "$DOCKER_BIN" image rm "$image_ref"
            ;;
        push)
            "$DOCKER_BIN" push "$image_ref"
            ;;
        pull)
            "$DOCKER_BIN" pull "$image_ref"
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
    run_action "$action" "$version"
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
            [[ $# -eq 2 ]] || die "动作 $1 必须指定版本"
            [[ -n "$2" ]] || die "动作 $1 必须指定版本"
            run_action "$1" "$2"
            ;;
        *)
            usage >&2
            die "不支持的动作：$1"
            ;;
    esac
}

main "$@"
