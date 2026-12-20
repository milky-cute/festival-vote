# 축제 투표

학생이 QR코드로 접속해 로그인 없이 투표하고, 제출 직후 결과(득표수·비율)를 보는 모바일 웹앱입니다.
운영진은 **편집** 탭에서 관리자 PIN으로 투표와 선택지를 관리합니다.

- 호스팅: GitHub Pages (빌드 과정 없는 정적 파일)
- 데이터: Supabase (Postgres)
- 라이브러리: `vendor/` 폴더에 들어 있어서 외부 CDN이 막혀도 동작합니다.

## 파일 구성

| 파일 | 하는 일 |
|---|---|
| `index.html` | 화면 구조 (투표 / 결과 / 편집 탭) |
| `style.css` | 디자인 |
| `app.js` | 화면 전환, 투표, 결과, 편집 기능 |
| `config.js` | Supabase 주소와 anon key (직접 채움) |
| `supabase/schema.sql` | 테이블 · 보안 규칙(RLS) · 서버 함수 전부 |
| `vendor/supabase.js` | supabase-js 2.120.1 (MIT) |
| `vendor/qrcode.js` | qrcode 1.5.4 (MIT) |

---

## 설정 · 배포 순서

### 1. Supabase 프로젝트 만들기
1. <https://supabase.com> 에 로그인한 뒤 **New project**를 누릅니다.
2. 이름과 DB 비밀번호를 정하고, 지역은 **Northeast Asia (Seoul)**를 고릅니다.
3. 만들 때 **Data API**를 켜 둔 상태로 둡니다(기본값).

### 2. 스키마 실행
1. 왼쪽 메뉴에서 **SQL Editor** → **New query**를 엽니다.
2. `supabase/schema.sql` 내용을 전부 붙여 넣고 **Run**을 누릅니다.
3. `Success. No rows returned`가 나오면 완료입니다. 이 파일은 여러 번 실행해도 안전합니다.

### 3. 관리자 PIN 정하기
SQL Editor에서 **새 쿼리**를 열고 아래 한 줄을 실행합니다. 따옴표 안의 글자를 원하는 PIN으로 바꾸세요.

```sql
select set_admin_pin('여기에-8자-이상-PIN');
```

- **영문과 숫자를 섞어 8자 이상**으로 정하세요. 8자보다 짧으면 `pin_too_short` 오류가 납니다.
  누구나 서버 함수를 호출해 볼 수 있어서, 짧은 숫자 PIN은 프로그램으로 금방 맞혀집니다.
- 실행한 뒤에는 이 쿼리를 **저장하지 말고** 지우세요. PIN은 해시(bcrypt)로만 DB에 저장됩니다.
- PIN을 바꿀 때도 같은 명령을 새 PIN으로 다시 실행하면 됩니다. 편집 탭에 로그인해 있던 사람은 다음 작업을 할 때 자동으로 로그아웃됩니다.

### 4. config.js 채우기
1. Supabase 대시보드에서 **Project Settings**로 들어갑니다.
   - **Data API**(또는 **API**) 메뉴에서 **Project URL**을 복사합니다.
   - **API Keys** 메뉴에서 **anon public** 키를 복사합니다. 새 프로젝트라면 `sb_publishable_…`로 시작하는 **publishable** 키입니다.
   - **service_role / secret 키는 절대 넣지 마세요.**
2. `config.js`의 두 값을 바꿉니다.

```js
export const SUPABASE_URL = 'https://abcdefghijkl.supabase.co';
export const SUPABASE_ANON_KEY = '복사한 anon(publishable) 키';
```

> anon key는 웹페이지에 공개돼도 괜찮은 키입니다. 이 키로 할 수 있는 일은 투표 목록·선택지 **읽기**와 서버 함수를 통한 **투표 제출**뿐입니다.
> 투표 만들기·수정·삭제·초기화 같은 운영진 작업은 서버에서 PIN을 확인하고, 표 기록과 PIN 해시는 아예 읽을 수 없습니다.

### 5. 내 컴퓨터에서 미리 보기 (선택)
`festival-vote` 폴더에서 실행합니다.

```bash
python -m http.server 8000
```

브라우저에서 <http://localhost:8000> 을 엽니다. 파일을 더블클릭해서 열면 ES 모듈이 동작하지 않으니 꼭 서버로 여세요.

### 6. GitHub Pages에 올리기
1. GitHub에서 새 저장소를 만듭니다(예: `festival-vote`).
2. 이 폴더의 **내용물**(`index.html`이 저장소 맨 위에 오도록)을 올립니다.
3. 저장소 **Settings → Pages**로 갑니다. **Source: Deploy from a branch**를 고르고 `main` / `/(root)`를 선택한 뒤 **Save**를 누릅니다.
4. 1~2분 뒤 `https://<아이디>.github.io/<저장소이름>/` 주소가 열리면 완료입니다.

### 7. 투표 만들기 · QR 뽑기
1. **배포된 github.io 주소**에서 **편집** 탭을 열고 PIN을 입력합니다.
2. 투표 제목을 넣고 **투표 추가**를 누른 뒤, 선택지를 하나씩 추가합니다.
3. **QR 다운로드**를 눌러 PNG를 받습니다. QR에는 패널 아래에 보이는 주소(`…/?poll=<id>`)가 들어갑니다.
   - QR은 **꼭 배포된 주소에서** 만드세요. `localhost`에서 만들면 학생 휴대폰에서 열리지 않는 주소가 들어갑니다.
4. 진행 중인 투표가 하나뿐이면, 사이트 첫 화면에서도 바로 그 투표가 열립니다.

### 8. 축제 전날 확인
- Supabase 무료 프로젝트는 **1주일 동안 사용이 없으면 일시정지**됩니다. 축제 전날 대시보드에 들어가 프로젝트가 켜져 있는지 확인하세요(Paused 상태면 **Restore**).
- 학교 와이파이에 연결한 휴대폰으로 QR을 찍어 투표 → 결과까지 한 번 해 보고, 편집 탭에서 **득표 초기화**를 눌러 시험 표를 지웁니다.

---

## 쓰는 법 요약

| 탭 | 누가 | 하는 일 |
|---|---|---|
| 투표 | 학생 | 선택지 고르기 → "○○에 투표할까요?" 확인 → 결과 화면으로 이동 |
| 결과 | 학생 | 내가 투표한 투표의 득표수·비율·1위. 10초마다 자동 새로고침, 수동 새로고침 버튼도 있음 |
| 편집 | 운영진 | 투표 추가·삭제·제목 수정, 선택지 추가·삭제·이름 수정(✏️)·순서 바꾸기(▲▼), 열기/마감, 득표 초기화, QR 다운로드 |

- 결과는 **그 투표에 투표한 기기에서만** 볼 수 있습니다(서버에서 확인). 운영진은 편집 탭에서 투표별 총 투표수를 볼 수 있고, 선택지별 결과는 직접 투표한 뒤 결과 탭에서 봅니다.
- 마감한 투표는 투표 탭 목록에서 사라집니다. 그 투표의 QR로 들어오면 "마감된 투표예요"라고 안내하고, 이미 투표한 기기에는 결과를 보여 줍니다.

## 앱을 업데이트했을 때 (schema.sql 다시 실행)
새 기능이 DB를 바꾸면 `supabase/schema.sql`이 함께 바뀝니다. SQL Editor에서 **바뀐 파일 전체를 다시 실행**하면 됩니다.
- 기존 투표·선택지·표·PIN은 그대로 남습니다. 새로 필요한 칸과 함수만 추가됩니다.
- 다시 실행하기 전까지 학생 투표는 그대로 되고, 새 기능 버튼만 "연결이 불안정해요"로 실패합니다.
- 예: 선택지 순서(▲▼)·이름 수정(✏️) 기능은 schema.sql을 다시 실행해야 동작합니다.

## 결과 백업 (축제가 끝난 뒤)
SQL Editor에서 실행하면 선택지별 최종 득표가 나옵니다. 결과 표 오른쪽 위의 다운로드 버튼으로 CSV를 받을 수 있습니다.

```sql
select p.title as 투표, o.label as 선택지, count(v.id) as 득표
from polls p
join options o on o.poll_id = p.id
left join votes v on v.option_id = o.id
group by p.title, o.label
order by p.title, 득표 desc;
```

## 몰표 확인 · 정리
SQL Editor에서 실행하면 1분 단위로 표가 몰린 구간이 나옵니다. 축제 현장에서 1분에 한 선택지로 수십 표 이상이 갑자기 들어왔다면 조작을 의심해 볼 만합니다.

```sql
select p.title as 투표, o.label as 선택지,
       date_trunc('minute', v.created_at) as 분, count(*) as 표수
from votes v
join polls p on p.id = v.poll_id
join options o on o.id = v.option_id
group by p.title, o.label, date_trunc('minute', v.created_at)
having count(*) >= 20
order by 표수 desc;
```

조작으로 판단한 구간은 아래처럼 지울 수 있습니다. **선택지 이름과 시각을 꼭 확인한 뒤** 실행하세요. 지운 표는 되돌릴 수 없습니다.

```sql
delete from votes
where option_id = (select id from options where label = '선택지 이름' limit 1)
  and created_at >= '2026-12-24 14:05:00+09' and created_at < '2026-12-24 14:06:00+09';
```

## 알려진 한계
- **중복 투표는 "기기의 브라우저" 단위로 막습니다.** 브라우저 저장소(localStorage)의 기기 ID로 구분하기 때문에, 아래 경우에는 같은 사람이 다시 투표할 수 있습니다.
  - 시크릿(비공개) 탭
  - 다른 브라우저 (크롬 ↔ 삼성 인터넷 ↔ 사파리)
  - 카카오톡·인스타그램 안의 브라우저 ↔ 일반 브라우저
  - 브라우저의 방문 기록·사이트 데이터 삭제
- **작정하고 조작하면 표를 대량으로 넣을 수 있습니다.** 기기 ID는 브라우저가 만들기 때문에, 개발자 도구에서 기기 ID를 바꿔 가며 투표 함수를 반복 호출하면 1분에 수백 표도 들어갑니다. 학교 와이파이는 모두 같은 IP라 IP로 막을 수도 없습니다. 아래 "몰표 확인" 쿼리로 수상한 몰표를 찾아 지울 수 있습니다.
- 운영진이 **선택지를 삭제**하거나 **득표를 초기화**하면, 그 표를 던졌던 기기들은 다시 투표할 수 있습니다.
- 결과는 실시간 연결이 아니라 10초마다 다시 불러오는 방식입니다.

## vendor 파일
`vendor/supabase.js`와 `vendor/qrcode.js`는 npm 패키지(`@supabase/supabase-js` 2.120.1, `qrcode` 1.5.4, 모두 MIT 라이선스)를 esbuild로 한 파일씩 묶은 결과물입니다. 직접 수정하지 마세요.
