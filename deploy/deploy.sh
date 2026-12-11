#!/usr/bin/env bash
set -euo pipefail

is_image_tag() {
    local LC_ALL=C
    [[ $1 =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]]
}

load_image_tag() {
    local rest line key prefix value quote length
    local assignment='^([[:blank:]]*(export[[:blank:]]+)?([^[:space:]#=:]+)[[:blank:]]*[:=][[:blank:]]*)(.*)$'
    local double_quoted='^"(([^"\\]|\\.)*)"'
    local single_quoted="^'(([^'\\\\]|\\\\.)*)'"

    contents= image_tag= tag_offset= tag_end= tag_quote=
    if [[ -e $env_file ]]; then
        # Keep trailing newlines through command substitution.
        contents=$(cat -- "$env_file" && printf '.')
        contents=${contents%.}
    fi

    # Skip whole quoted values so an IMAGE_TAG inside another value is left alone.
    rest=$contents
    while [[ -n $rest ]]; do
        line=${rest%%$'\n'*}
        if [[ $line =~ $assignment ]]; then
            prefix=${BASH_REMATCH[1]}
            key=${BASH_REMATCH[3]}
            value=${BASH_REMATCH[4]}
            rest=${rest:${#prefix}}
            quote=
            if [[ $value == \"* || $value == \'* ]]; then
                if [[ $rest =~ $double_quoted || $rest =~ $single_quoted ]]; then
                    quote=${rest:0:1}
                    value=${BASH_REMATCH[1]}
                    length=${#BASH_REMATCH[0]}
                else
                    printf 'В .env есть незакрытое значение в кавычках.\n' >&2
                    return 1
                fi
            else
                value=${value%%' #'*}
                value=${value%"${value##*[![:space:]]}"}
                length=${#value}
            fi
            if [[ $key == IMAGE_TAG ]]; then
                image_tag=$value
                tag_offset=$((${#contents} - ${#rest}))
                tag_end=$((tag_offset + length))
                tag_quote=$quote
            fi
            rest=${rest:$length}
        fi
        [[ $rest == *$'\n'* ]] || break
        rest=${rest#*$'\n'}
    done
}

CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
git pull --ff-only

if [[ ! -t 0 ]]; then
    printf 'Запустите скрипт в терминале для выбора тега.\n' >&2
    exit 1
fi

env_file=.env
if [[ -L $env_file ]]; then
    env_file=$(readlink -f -- "$env_file")
fi
load_image_tag
current_tag=${image_tag:-latest}
printf 'Текущий IMAGE_TAG: %q\n' "$current_tag"
default_tag=
if is_image_tag "$current_tag"; then
    default_tag=$current_tag
fi

prompt='Новый тег (Enter — применить, Ctrl+C — отменить): '
read_options=(-e -r)
if (( BASH_VERSINFO[0] >= 4 )); then
    read_options+=(-i "$default_tag")
elif [[ -n $default_tag ]]; then
    prompt="Новый тег [$default_tag] (Enter — применить, Ctrl+C — отменить): "
fi

trap 'printf "\nДеплой отменён.\n" >&2; exit 130' INT
while true; do
    if ! IFS= read "${read_options[@]}" -p "$prompt" new_tag; then
        printf '\nДеплой отменён.\n' >&2
        exit 0
    fi
    if (( BASH_VERSINFO[0] < 4 )) && [[ -z $new_tag ]]; then
        new_tag=$default_tag
    fi
    if is_image_tag "$new_tag"; then
        break
    fi
    printf 'Введите от 1 до 128 символов из набора A–Z, a–z, 0–9, _, . и -. Точка и дефис запрещены в начале.\n' >&2
done
trap - INT

# Read again in case the file was edited while the prompt was open.
load_image_tag
if [[ -n $tag_offset ]]; then
    contents=${contents:0:tag_offset}$tag_quote$new_tag$tag_quote${contents:tag_end}
else
    newline=$'\n'
    if [[ $contents == *$'\r\n'* ]]; then
        newline=$'\r\n'
    fi
    if [[ -n $contents && $contents != *$'\n' ]]; then
        contents+=$newline
    fi
    contents+="IMAGE_TAG=$new_tag$newline"
fi

# Keep the temporary copy ignored by Git and on the same filesystem for the rename.
temp_dir=$(mktemp -d "${env_file}.XXXXXX")
temp_env=$temp_dir/.env
trap 'rm -f -- "$temp_env"; rmdir -- "$temp_dir"' EXIT
if [[ -e $env_file ]]; then
    cp -p -- "$env_file" "$temp_env"
fi
(umask 077; printf '%s' "$contents" > "$temp_env")
mv -f -- "$temp_env" "$env_file"
rmdir -- "$temp_dir"
trap - EXIT

unset IMAGE_TAG
compose=(docker compose --env-file .env -f docker-compose.yml)
"${compose[@]}" pull
"${compose[@]}" up -d
printf '\nТег Vikunja: %s\n' "$new_tag"
"${compose[@]}" ps --all
