---
name: shotlog-logging
description: How to name cuts and scenes when recording generations in shotlog, so they show up on the timeline and 콘티 table. Use before calling log_run, set_conti, edit_cut, set_scene or attach_record, when a record shows up outside the timeline, or when the user asks to put something into a cut. 컷 이름 규칙, 컷에 넣기, 씬 정하기.
---

# shotlog: 컷에 넣는 규칙

**한 줄 규칙: `cut`에는 컷 번호만, 변형·용도는 `tag`에.** 컷 번호가 있으면 영상의 컷이 되고, 없으면 타임라인 옆 노드가 된다.

```
log_run  cut: "cut_002"   tag: "air"     ← 컷 2의 히스토리, "air" 상자 안
log_run  cut: "cut_002a"                 ← 컷 2 다음의 별도 컷 (서브컷)
log_run  cut: "thumb"                    ← 컷이 아닌 기록 (썸네일, 의상, 로고 …)
```

## 이름이 읽히는 방식

| 쓴 이름 | 결과 |
| --- | --- |
| `cut_002`, `cut2`, `C02`, `shot02`, `컷2`, `exit_c02` | 컷 2. 대소문자, 앞의 프로젝트 이름, `_`·`-`·띄어쓰기는 상관없음 |
| `c02a`, `cut_002a` | 서브컷 2a. 영상에 따로 들어가는 컷일 때만 |
| `c02_air`, `c02r_leader` | 컷 2 안의 상자 "air", "r_leader" |
| `s1c02`, `s01_c002`, `sc1_cut02` | 씬 1의 컷 2 |
| `thumb_v3`, `costume`, `sheet_A` | 컷이 아님. 타임라인 옆 노드 |

- 새로 기록할 때는 `cut_NNN` 형식을 쓴다. 이미 있는 이름은 바꾸지 않는다.
- 같은 컷을 다시 뽑거나 고친 것은 새 컷이 아니라 같은 `cut`의 다음 테이크다. `cut_002_v2`처럼 버전을 붙이지 않는다.
- 프로젝트에 컷 번호표가 있으면 그 번호를 따른다. 번호를 모르면 `list_cuts`로 확인하고, 그래도 모르면 사용자에게 묻는다.
- `log_run` 결과에 `hint`가 있으면 이름이 다르게 읽혔거나 컷을 못 찾았다는 뜻이다. 읽고 다음 기록부터 맞춘다.

## 이미 다른 이름으로 기록했을 때

- 컷에 넣기: `attach_record(action: "attach", record: "thumb_v3", cut: "cut_002")`
- 컷에서 떼기: `action: "detach"`. 자동 규칙으로 되돌리기: `action: "auto"`
- 사용자가 어느 컷인지 말했거나 확인했을 때만 한다. 화면에서 노드를 컷 위로 끌어도 된다.
- 손으로 정한 것은 이름 규칙보다 우선하고 계속 남는다.

## 씬

- 컷 번호는 영상 전체에서 이어진다. 씬이 바뀌어도 1부터 다시 세지 않는다.
- 씬은 이름에 넣지 않아도 된다: `set_scene(cuts: ["cut_001", "cut_002"], scene: "1", name: "공연장")`
- 정하지 않으면 이름(`s1c01`)이나 콘티 비고의 `#1 공연장` 제목에서 읽는다. 사용자가 화면에서 고친 씬이 우선이니 덮어쓰지 않는다.
- 컷을 중간에 넣을 때는 `edit_cut(action: "insert")`. 새 컷은 앞 컷의 씬을 이어받는다.
