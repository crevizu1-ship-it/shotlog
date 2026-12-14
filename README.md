# shotlog

AI 영상·이미지 작업 중 생성한 모든 결과물을 자동으로 기록하고 비교하는 **Claude Code 플러그인**입니다.
버전 관리 툴이라기보다는 생성물 **에셋 관리 툴**에 가깝습니다.

> 상태: 스켈레톤만 있음. 기능 구현 전입니다.
> 설계 문서: https://claude.ai/artifact/GtZ8hD7FnE9ALdrQnZ46md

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
packages/server              로컬 서버 + MCP (Node, TypeScript)
packages/web                 웹 뷰어 (React, Vite)
```

## 개발

```bash
npm install
npm run dev:server   # http://127.0.0.1:7420/api/health
npm run dev:web      # Vite 개발 서버 (/api 는 로컬 서버로 프록시)
```

환경 변수:

- `SHOTLOG_HOST` (기본 `127.0.0.1`): Tailscale 등으로 원격 접속하려면 `0.0.0.0` 또는 Tailscale IP
- `SHOTLOG_PORT` (기본 `7420`)
