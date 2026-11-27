#!/bin/sh
set -eu

if [ "$#" -eq 0 ]; then
  echo "用法: retrieve-legal-clauses.sh '法律问题1' ['法律问题2' ...]" >&2
  exit 2
fi

key_file="${DSH_LEGAL_RELAY_KEY_FILE:-${RAGFLOW_API_KEY_FILE:-}}"
if [ -n "$key_file" ]; then
  RAGFLOW_API_KEY="$(cat "$key_file")"
fi
: "${RAGFLOW_API_KEY:?合同审核知识库连接未配置，请由部署维护人员检查该实例的法律检索连接}"

ragflow_url="${DSH_LEGAL_RELAY_URL:-${RAGFLOW_URL:-http://ragflow-cpu}}"
dataset_id="${RAGFLOW_DATASET_ID:-26f85aba859911f1a4d14382ba2d3acd}"
all_chunks='[]'
question_index=0

for question in "$@"; do
  if [ -z "$question" ]; then
    continue
  fi

  response="$(
    jq -n \
      --arg dataset_id "$dataset_id" \
      --arg question "$question" \
      '{
        dataset_ids: [$dataset_id],
        question: $question,
        page: 1,
        page_size: 8,
        top_k: 128,
        similarity_threshold: 0.25,
        vector_similarity_weight: 0.35,
        highlight: false,
        keyword: false,
        toc_enhance: false,
        use_kg: false
      }' |
    curl \
      --silent \
      --show-error \
      --fail-with-body \
      --max-time 30 \
      --retry 1 \
      --retry-delay 3 \
      --request POST \
      --url "${ragflow_url%/}/api/v1/retrieval" \
      --header "Authorization: Bearer ${RAGFLOW_API_KEY}" \
      --header "Content-Type: application/json; charset=utf-8" \
      --data-binary @-
  )"

  chunks="$(
    printf '%s\n' "$response" |
    jq --argjson question_index "$question_index" '
      if .code != 0 then
        error(.message // "RAGFlow 检索失败")
      else
        [
          ((.data.chunks // [])[:8])[] |
          {
            content: (((.content // .content_with_weight // "") | tostring)[0:2500]),
            document_id: (.document_id // ""),
            chunk_id: (.id // .chunk_id // ""),
            document_name: (
              [.document_name, .docnm_kwd, .document_keyword, .doc_name] |
              map(select(type == "string" and length > 0)) |
              (first // "")
            ),
            similarity: (.similarity // null),
            page_number: (.page_num // .page_number // null),
            _question_indexes: [$question_index]
          }
        ]
      end
    '
  )"

  all_chunks="$(
    printf '%s\n%s\n' "$all_chunks" "$chunks" |
    jq -s '.[0] + .[1]'
  )"
  question_index=$((question_index + 1))
done

printf '%s\n' "$all_chunks" |
jq '
  def normalized_content:
    (.content // "")
    | tostring
    | ascii_downcase
    | gsub("[[:space:]　]+"; "")
    | gsub("[，。；：、,.;:（）()【】《》“”]"; "");

  def identity_key:
    if (.chunk_id // "") != "" then
      "chunk:" + .chunk_id
    else
      "fallback:" + (.document_id // "") + ":" + normalized_content
    end;

  def merge_group:
    . as $group
    | ($group | max_by(.similarity // 0))
      + {
          _question_indexes:
            ($group | map(._question_indexes[]) | unique)
        };

  map(select((.content // "") | length > 0))
  | sort_by(identity_key)
  | group_by(identity_key)
  | map(merge_group)
  | sort_by(normalized_content)
  | group_by(normalized_content)
  | map(merge_group)
  | sort_by(-(.similarity // 0))
  | reduce .[] as $item (
      {selected: [], counts: {}};
      ($item._question_indexes // []) as $indexes
      | . as $state
      | ([
          $indexes[]
          | tostring as $key
          | select(($state.counts[$key] // 0) < 2)
          | $key
        ]) as $available
      | if
          (.selected | length) < 10
          and ($available | length) > 0
        then
          .selected += [$item]
          | reduce $indexes[] as $index (
              .;
              ($index | tostring) as $key
              | if (.counts[$key] // 0) < 2 then
                  .counts[$key] = ((.counts[$key] // 0) + 1)
                else
                  .
                end
            )
        else
          .
        end
    )
  | .selected
  | map(del(._question_indexes))
'
