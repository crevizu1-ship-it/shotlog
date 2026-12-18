# shotlog

AI 영상·이미지 작업 중 생성한 모든 결과물을 자동으로 기록하고 비교하는 **Claude Code 플러그인**입니다.
버전 관리 툴이라기보다는 생성물 **에셋 관리 툴**에 가깝습니다.

> 상태: 백엔드(자동 기록 저장소·인박스 수집·API) 동작. 웹 UI는 임시 목록.
> 설계 문서: https://claude.ai/artifact/GtZ8hD7FnE9ALdrQnZ46md


## 설치 (Claude Code 플러그인, 어느 컴퓨터든)

필요: Node.js 22.5 이상 (`node -v`). 썸네일은 ffmpeg가 PATH에 있으면 만들어집니다 (없으면 썸네일 없이 기록만).

Claude Code에서:
```
/plugin marketplace add crevizu1-ship-it/shotlog
/plugin install shotlog@shotlog
```
설치 뒤 Claude Code를 다시 시작하고, 기록할 프로젝트 폴더에서 `/shotlog:shotlog 프로젝트이름` 을 실행하면 그 프로젝트가 켜지고 화면(`open_viewer`)이 열립니다. 켜지 않은 프로젝트에서는 아무것도 기록하지 않습니다.

플러그인은 `plugin/` 의 번들(`mcp.mjs`, `server.mjs`, `web/`)로 돌아가서 npm install이 필요 없습니다. 코드를 고친 뒤에는 `npm run build` 로 번들을 다시 만들어 커밋합니다.

## 핵심 아이디어

- **자동 기록**: Claude Code 훅/MCP로 생성 실행(run)을 `.shotlog/` SQLite에 자동 저장
- **비교**: 항목 2~3개를 체크해서 나란히 비교
- **작게 시작**: 자동 기록 + 비교부터. RAM 절약을 위해 프록시(저해상도 사본) 우선

## UI

- **기본 화면**: 세로 타임라인. 최신 생성물이 위에서부터 쌓임 (레벨 1)
- **레벨 2**: 카테고리 또는 버전별 그룹, 그룹 안에서는 시간순
- **계보(lineage)**: 각 항목에 소스 썸네일 + depth 배지. 캔버스(React Flow)는 필요할 때만 열기
- **항목 정보(비고/설명란)**
  - 소스: 플랫폼(Higgsfield / 로컬 ComfyUI 등) + 모델, seed, 크레딧, 워크플로
  - 자동 채움: Higgsfield는 플러그인으로, ComfyUI는 PNG 메타데이터로, 그 외는 수동 선택·수정
  - 레퍼런스 입력 + 프롬프트 표시
  - 프롬프트의 `@멘션`은 칩으로 렌더링 (썸네일, 호버 미리보기, 클릭 시 해당 레퍼런스 항목으로 이동, depth 배지)

## 스택

| 영역 | 기술 |
| --- | --- |
| 웹 뷰어 | React + TypeScript + Vite, React Flow (캔버스) |
| 로컬 서버 | Node + SQLite (`.shotlog/`), MCP 서버 겸용 |
| 미디어 | ffmpeg, sharp (썸네일·프록시) |
| 접근 | ComfyUI처럼 브라우저에서 localhost로 접속. 원격 접속은 Tailscale |

## 구조

```
.claude-plugin/plugin.json   Claude Code 플러그인 매니페스트
.mcp.json                    MCP 서버 등록
hooks/hooks.json             생성 자동 기록 훅 (예정)
fixtures/sample-project      데모·테스트용 샘플 프로젝트
scripts/                     demo.mjs, make-fixture.mjs
packages/server              로컬 서버 + MCP (Node, TypeScript)
packages/web                 웹 뷰어 (React, Vite)
```

## 실행

Node 22.5 이상 필요 (`node:sqlite` 사용). 썸네일은 sharp(이미지)와 ffmpeg(영상 첫 프레임, PATH에 있을 때만)로 만듭니다.

```bash
npm install
npm run demo                          # 샘플 프로젝트로 실행 → http://127.0.0.1:7420
npm run build                         # 서버 + 웹 뷰어 빌드
npm start -- D:/path/to/project       # 빌드된 서버로 프로젝트 폴더 기록 시작
npm test                              # 서버 테스트
```

개발 모드:

```bash
npm run dev:server -- D:/path/to/project   # 서버 (tsx watch)
npm run dev:web                            # Vite 개발 서버 (/api 는 7420으로 프록시)
```

프로젝트 폴더는 CLI 인자 → `SHOTLOG_PROJECT` → 현재 폴더 순으로 정합니다.

환경 변수:

- `SHOTLOG_PROJECT`: 기록할 프로젝트 폴더
- `SHOTLOG_HOST` (기본 `127.0.0.1`): Tailscale 등으로 원격 접속하려면 `0.0.0.0` 또는 Tailscale IP
- `SHOTLOG_PORT` (기본 `7420`)

## 데이터

프로젝트 폴더마다 `<project>/.shotlog/` 가 생깁니다.

```
.shotlog/shotlog.db          SQLite (asset, run, run_input, run_output, cut, pin)
.shotlog/thumbs/             썸네일 (sha256 이름)
.shotlog/inbox/              사이드카 JSON을 넣는 곳 (자동 감시)
.shotlog/inbox/processed/    처리된 사이드카
.shotlog/inbox/failed/       실패한 사이드카 + .error.txt
```

- 파일은 sha256으로 식별합니다. 같은 해시 = 같은 에셋.
- **depth**: 원본 프레임·캐릭터 시트·그 크롭 = 0, 생성 결과 = 입력 depth 최댓값 + 1, 크롭·수작업 수정은 부모 depth를 물려받음.
- `ref_image` 단계에서 depth ≥ 1 입력을 쓰면 재투입 경고(`refeed: true`).
- **영상 길이**: ffprobe로 `duration_sec` 를 기록합니다. 컷 길이 = 확정된 영상 테이크 길이 → 최근 영상 테이크 길이 → 설정의 `duration` 순. 모르면 null.
- **테이크**: 컷 안의 생성 결과 하나 = 테이크. 컷마다 1, 2, 3… 순서로 번호가 붙습니다(기록된 순서).
- **확정 테이크**: 컷·단계(stage)별로 하나를 확정(핀)할 수 있고, 이력이 남으며 가장 최근 것이 현재 확정입니다.
- **프롬프트**: 받은 그대로(힉스필드 `@참조` 포함) 저장합니다. 화면용으로 문장 / 쉼표 구 / `@참조` 토큰으로 나눈 `promptParts` 를 함께 돌려주며, 이어 붙이면 원문과 똑같습니다.
- **레퍼런스 묶음(노드)**: 캐릭터·배경·소품처럼 늘 같이 붙는 파일들을 이름 붙은 묶음으로 둡니다 (kind: character, background, prop, other). 캔버스 위 박스 위치·크기(x, y, w, h)를 저장합니다. 사이드카 입력에 `{ "group": "캐릭터 C" }` 를 쓰면 그 시점의 멤버 전체가 입력으로 들어가고, 실행에는 어떤 묶음을 썼는지(`groups`)가 남습니다. 나중에 묶음을 고쳐도 이미 기록된 실행의 입력은 바뀌지 않습니다.
- **주석(annotation)**: 테이크(에셋)에 붙는 비고(note)와 펜슬 마킹(markup, 0~1 정규화 좌표 스트로크). 영상은 `time_sec` 로 특정 시점에 붙입니다. 원본 파일은 건드리지 않습니다. 작성자는 `user` 또는 `claude`.

### 사이드카 형식

`inbox/` 에 JSON 하나 = 생성 실행(run) 하나. 경로는 프로젝트 루트 기준 상대 경로.

```json
{
  "provider": "higgsfield",            // higgsfield | comfyui | local_script | manual
  "model": "nano-banana-pro",
  "job_id": "hf-job-0001",             // 같은 provider + job_id 는 한 번만 기록
  "cut": "cut01",
  "stage": "ref_image",                // ref_image | video | final
  "prompt": "@frame girl on a rooftop, @mina face",
  "negative": "",
  "settings": { "seed": 1111, "aspect_ratio": "16:9" },
  "inputs": [
    { "path": "source/cut01_frame.png", "role": "base_frame", "name": "frame" },
    { "path": "source/mina_face_crop.png", "role": "character_ref", "name": "mina",
      "origin": "crop", "parent": "source/mina_sheet.png" },
    { "media_id": "hf-media-42", "role": "motion_ref" }
  ],
  "outputs": [{ "path": "renders/cut01_ref_v1.png" }],
  "cost": { "amount": 2, "unit": "credits" },
  "started_at": "2026-12-14T09:00:00Z",
  "note": "first try",
  "created_by": "cv"
}
```

- 입력은 `path`, `sha256`(이미 기록된 에셋), `media_id`(로컬 파일 없는 원격 참조), `group`(레퍼런스 묶음 이름) 중 하나.
- 묶음 입력의 `role` 은 생략 가능 (character → character_ref, 그 외 → style_ref).
- `role`: base_frame, character_ref, crop_ref, mask, first_frame, last_frame, motion_ref, style_ref
- `origin`(처음 보는 입력일 때): source_frame(기본), character_sheet, crop, generated, hand_edit, composite
- `name` 은 프롬프트의 `@멘션` 이름입니다.

## API

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| GET | `/api/runs?cut=&model=&provider=&stage=&limit=` | 실행 목록 (최신순, 입력·출력·depth·썸네일 URL·refeed) |
| GET | `/api/runs/:id` | 실행 하나 |
| PUT | `/api/runs/:id/note` | 비고 수정 `{ "note": "..." }` |
| GET | `/api/compare?a=&b=` | 프롬프트 단어 diff + 바뀐 설정 키 |
| GET | `/api/cuts` | 컷 목록 (순서대로, 테이크 수 `takes`·시도 횟수 `attempts`·마지막 테이크 번호 `last_take`, 단계별 확정 테이크 `fixed`, 최근 확정 `fixedTake`, 시간 비례 타임라인용 `duration_sec`·`duration_source`·`start_sec`) |
| GET | `/api/cuts/:cut/takes` | 컷의 테이크 목록 (테이크 1부터) |
| GET | `/api/cuts/:cut/takes/:no` | 테이크 하나 (프롬프트 원문 + promptParts, 입력, 주석, 확정 여부) |
| POST | `/api/cuts/:cut/fixed` | 테이크 확정 `{ "take_no", "stage"?, "reason"? }` |
| GET | `/api/assets/:id/annotations` | 주석 목록 |
| POST | `/api/assets/:id/annotations` | 주석 추가 `{ "kind": "note"\|"markup", "text", "strokes", "time_sec", "author" }` |
| DELETE | `/api/annotations/:id` | 주석 삭제 |
| GET | `/api/records` | 컷이 아닌 기록 노드 (표지, 테이크 수, 위치) |
| POST | `/api/records/link` | 기록을 컷에 붙이기·떼기 `{ "records": [...], "action": "attach"\|"detach"\|"auto", "cut"? }` |
| POST | `/api/records/place` | 노드 위치 `{ "key", "ax", "ay" }` |
| POST | `/api/scenes` | 컷의 씬 `{ "cuts": [...], "scene": "1"\|""\|null, "name"? }` |
| GET | `/api/groups` | 레퍼런스 묶음 목록 (멤버, 사용한 실행 수, 박스 위치) |
| POST | `/api/groups` | 묶음 만들기 `{ "name", "kind", "x", "y", "w", "h" }` |
| GET | `/api/groups/:idOrName` | 묶음 하나 |
| PATCH | `/api/groups/:idOrName` | 이름·종류 변경, 박스 이동·크기 |
| POST | `/api/groups/:idOrName/members` | 멤버 추가 `{ "path" \| "asset_id", "label", "order" }` |
| DELETE | `/api/groups/:idOrName/members/:assetId` | 멤버 빼기 |
| POST | `/api/check-inputs` | 입력으로 쓸 파일들의 depth·재투입 경고 `{ "paths": [...] }` |
| GET | `/api/pins?cut=&history=1` | 현재 핀 (history=1 이면 전체 이력) |
| POST | `/api/pins` | 핀 지정 `{ "cut", "stage", "asset_id", "reason" }` |
| GET | `/api/thumbs/:assetId` | 썸네일 |
| GET | `/api/files/:assetId` | 원본 파일 (Range 지원) |
| POST | `/api/ingest` | inbox 즉시 처리 |

## Claude Code 플러그인 (MCP)

`.mcp.json` 이 `packages/server/dist/mcp.js` 를 MCP 서버(stdio)로 등록합니다. 먼저 `npm run build` 가 필요합니다.
어느 Claude Code 세션에서든 같은 도구를 쓰며, 프로젝트 폴더는 도구의 `project` 인자 → `SHOTLOG_PROJECT` → 현재 폴더 순으로 정합니다.
웹 서버와 동시에 써도 됩니다 (같은 SQLite를 WAL 모드로 공유).

| 도구 | 설명 |
| --- | --- |
| `log_run` | 생성 하나 기록 (사이드카 작성 후 바로 수집). 결과가 컷의 새 테이크가 됨. `cut`에는 컷 번호만, 변형·용도는 `tag`에 |
| `list_cuts` | 컷 목록 + 확정 테이크 |
| `list_takes(cut)` | 컷의 테이크 요약 (모델, 프롬프트, depth, 비고, 확정 여부) |
| `get_take(cut, take)` | 테이크 상세 |
| `add_note(cut, take \| asset_id, text, time_sec?, strokes?)` | 비고(왜 실패했는지 등) 또는 마킹 추가. 기본 작성자 claude |
| `set_fixed(cut, take, stage?, reason?)` | 테이크 확정 |
| `list_groups` / `create_group` / `update_group` | 레퍼런스 묶음 목록·만들기·수정(이름, 종류, 박스 위치) |
| `add_group_member` / `remove_group_member` | 묶음에 파일 넣기·빼기 |
| `link_sources(file, sources, action?)` | 파일(예: 캐릭터 시트)을 어떤 파일들로 만들었는지 기록·삭제. 화면에서 그 파일 왼쪽에 재료로 보임 |
| `edit_cut(action, cut?, after?)` | 영상의 컷 넣기(`cut_003` 다음이면 `cut_003a`)·옮기기·빼기·되살리기·일단 안 씀. 컷 이름은 바뀌지 않고 테이크·파일은 지우지 않음 |
| `set_conti(cut, dialogue?, note?)` | 콘티 표의 대사·설명과 비고 쓰기 |
| `set_scene(cuts, scene, name?)` | 컷들을 씬에 넣기·씬 이름 바꾸기. `""`는 씬 없음, `null`은 자동으로 되돌리기 |
| `attach_record(action, record, cut?)` | 다른 이름으로 기록된 것을 컷에 붙이기(attach)·떼기(detach)·자동 규칙으로 되돌리기(auto) |
| `check_inputs(paths)` | 생성 전에 입력 파일의 depth 확인, 재투입 경고 |

웹 뷰어(`packages/web`)는 지금은 API 확인용 임시 목록입니다. 타임라인·콘티북 캔버스 UI는 설계 확정 후 구현합니다.

### 컷 이름 규칙

**`cut`에는 컷 번호만, 변형·용도는 `tag`에.** 컷 번호가 있으면 영상의 컷이 되고, 없으면 타임라인 옆 노드가 됩니다.

| 쓴 이름 | 결과 |
| --- | --- |
| `cut_002`, `cut2`, `C02`, `shot02`, `컷2`, `exit_c02` | 컷 2 (대소문자, 앞의 프로젝트 이름, 구분 기호는 상관없음) |
| `c02a` | 서브컷 2a (영상에 따로 들어가는 컷) |
| `c02_air` | 컷 2 히스토리 안의 상자 "air" |
| `s1c02`, `s01_c002` | 씬 1의 컷 2 (컷 번호는 영상 전체에서 이어짐) |
| `thumb_v3`, `costume` | 컷이 아님: 타임라인 옆 노드 |

화면에서 노드를 컷 위로 끌거나 "컷에 붙이기"를 누르면 컷에 들어가고, 상자의 ⋯ 메뉴에서 뗄 수 있습니다. 손으로 정한 것이 규칙보다 우선합니다.
씬은 이름(`s1c01`)이나 콘티 비고의 `#1 공연장` 제목에서 읽고, 콘티 표의 씬 칸이나 `set_scene`으로 고칩니다.
플러그인으로 설치하면 AI가 같은 규칙을 `shotlog-logging` 스킬로 읽습니다.

## 윈도우에서 바로 쓰기

- `shotlog.bat` 더블클릭 → 프로젝트 폴더 경로를 묻고(폴더를 창에 끌어다 놓아도 됨) 화면을 엽니다. 폴더를 bat 위에 끌어다 놓거나 `shotlog.bat "D:\경로\프로젝트"` 로도 됩니다. 처음엔 설치·빌드를 자동으로 합니다. 창을 닫으면 꺼집니다.
- 화면(뷰어)은 하나만 뜨고 모든 프로젝트를 보여줍니다. 위쪽 프로젝트 이름을 눌러 바꿉니다. 다른 프로젝트의 `shotlog.bat`을 실행하면 이미 켜진 화면에 그 프로젝트가 추가되어 열립니다. 포트는 7420부터 비어 있는 것을 자동으로 고르니 신경 쓸 필요가 없습니다.
- 예전 버전 화면이 켜져 있으면 새 버전으로 바꾸고, 거기 열려 있던 프로젝트도 그대로 가져옵니다.
- `install-project.bat "D:\경로\프로젝트"` → 그 폴더에 `shotlog.bat`(그 폴더 화면 열기), `.mcp.json`의 `shotlog` 서버(다른 서버 설정은 유지, 바꾸기 전 `.bak-` 백업), `.shotlog/` 를 만듭니다. 그 폴더에서 Claude Code를 새로 열고 MCP 서버 사용을 한 번 허용하면 shotlog 도구가 생깁니다.

## 프로젝트별로 켜기 (Claude 데스크톱 앱 등)

shotlog MCP 도구는 켜 둔 프로젝트에서만 동작합니다. 등록된 프로젝트 이름(또는 `.shotlog/` 가 있는 폴더, 또는 `SHOTLOG_PROJECT`)이 없으면 아무것도 기록하지 않고 "not activated"만 돌려줍니다.
- 등록부: `%USERPROFILE%\.shotlog\projects.json` (`{"projects": {"my_video": "D:/projects/my_video"}}`)
- 도구: `list_projects`, `register_project(name, folder)` (사용자가 켜 달라고 할 때만)
- 데스크톱 앱처럼 MCP 서버가 앱 전체에 하나인 곳에서는, 그 프로젝트의 지침에 "shotlog 프로젝트: my_video" 처럼 적어 두면 Claude가 그 이름을 `project` 로 넘깁니다. 지침에 없는 프로젝트에서는 도구를 부르지 않습니다.

