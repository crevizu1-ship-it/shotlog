---
description: 이 프로젝트에서 shotlog 켜기 / 화면 열기
argument-hint: "[프로젝트 이름]"
---
shotlog를 이 프로젝트에서 쓰도록 준비한다.

1. `list_projects`로 등록된 프로젝트를 확인한다.
2. 인수($ARGUMENTS)로 이름이 왔거나, 현재 폴더가 이미 등록되어 있으면 그 이름을 쓴다. 둘 다 없으면 사용자에게 프로젝트 이름과 폴더(기본: 현재 작업 폴더)를 물어보고, 확인을 받은 뒤 `register_project`로 등록한다.
3. 그 이름으로 `open_viewer`를 불러 화면을 열고 URL을 알려준다.
4. 프로젝트 지침(CLAUDE.md 또는 프로젝트 Instructions)에 `shotlog 프로젝트: <이름>` 줄이 없으면 넣을지 묻는다. 이 줄이 있어야 다음 대화에서도 생성할 때마다 `log_run`으로 기록한다.
