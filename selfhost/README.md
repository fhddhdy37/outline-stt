# Outline self-host

Outline만 단독으로 띄우는 Docker Compose 스택입니다. 구성은 Outline, PostgreSQL, Redis, 로컬 메일 테스트용 Mailpit, 그리고 Outline만 프록시하는 Caddy입니다.

## 실행

```bash
cd outline-selfhost
docker compose --env-file outline.env up -d
```

서버 주소 예시 (실제 값은 git에 올리지 않는 `.env` / `outline.env`에 설정합니다):

- Public URL: `https://wiki.example.com` (`.env`의 `GATEWAY_DOMAIN`)
- Outline VPN origin: `http://SERVER_IP:8081` (`.env`의 `UPSTREAM_ORIGIN`)
- Outline LAN origin: `http://LAN_IP:8081`
- Mailpit LAN: `http://LAN_IP:8026`
- Mailpit Tailscale: `http://SERVER_IP:8026`

`outline.env`의 `URL`은 이메일 링크와 콜백의 기준 주소입니다. 외부 게이트웨이 PC의 nginx가 공개 도메인(`GATEWAY_DOMAIN`) 요청을 받고, VPN을 통해 이 서버의 origin(`UPSTREAM_ORIGIN`)으로 프록시하는 구조입니다. Gateway는 LAN IP와 Tailscale IP처럼 임시 주소 여러 개로 앱을 열 수 있도록 CSP를 제거합니다. 운영 도메인으로 고정할 때는 아래처럼 바꾸면 됩니다.

```bash
./configure-public-url.sh http://SERVER_IP_OR_DOMAIN:8081
```

도메인과 HTTPS를 붙인 뒤에는 예를 들어 이렇게 바꿉니다.

```bash
./configure-public-url.sh https://wiki.example.com
```

## 외부 게이트웨이 nginx

도메인 `wiki.example.com`은 외부 게이트웨이 PC의 공인 IP를 바라보게 둡니다. 게이트웨이 PC가 Tailscale 같은 VPN으로 이 서버 PC에 접근할 수 있어야 하며, 이 서버 PC의 VPN 원본 주소는 `http://SERVER_IP:8081`입니다.

게이트웨이 PC의 nginx 설정은 도메인·origin을 뺀 템플릿으로 커밋되어 있고, `.env`의 `GATEWAY_DOMAIN`과 `UPSTREAM_ORIGIN`을 채운 뒤 `gateway/render.sh`로 실제 conf를 생성합니다(생성물은 git에 올라가지 않음).

- `gateway/nginx-gateway.bootstrap.conf.template`: 인증서 발급 전 HTTP 확인용
- `gateway/nginx-gateway.conf.template`: 인증서 발급 후 최종 HTTPS 프록시용

```bash
# .env 에 GATEWAY_DOMAIN / UPSTREAM_ORIGIN 을 채운 뒤
./gateway/render.sh   # → gateway/nginx-gateway.conf, gateway/nginx-gateway.bootstrap.conf 생성
```

게이트웨이 PC에서 먼저 원본 연결을 확인합니다.

```bash
curl -I http://SERVER_IP:8081/_health
curl -I -H 'Host: wiki.example.com' http://SERVER_IP:8081/_health
```

일반적인 Ubuntu nginx라면 아래 순서로 설정합니다.

```bash
sudo apt install -y nginx certbot
sudo mkdir -p /var/www/certbot
sudo cp gateway/nginx-gateway.bootstrap.conf /etc/nginx/conf.d/outline-gateway.conf
sudo nginx -t
sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/certbot -d wiki.example.com
sudo cp gateway/nginx-gateway.conf /etc/nginx/conf.d/outline-gateway.conf
sudo nginx -t
sudo systemctl reload nginx
```

게이트웨이 PC가 공유기 뒤에 있다면 공유기에서 TCP 80/443을 게이트웨이 PC로 포트포워딩해야 합니다. 방화벽을 쓰는 경우에도 80/443 인바운드를 열어야 합니다.

## 첫 관리자

첫 관리자는 부트스트랩 스크립트로 만들고, 그 뒤 Outline에서 이메일 로그인을 요청합니다.

```bash
./bootstrap-admin.sh admin@example.com --name "Admin"
```

SMTP를 실제 메일로 바꾸기 전에는 로그인 메일이 Mailpit에 도착합니다. 실제 SMTP를 설정한 뒤에는 사용자의 실제 메일함으로 갑니다.

## 실제 메일 발송

현재 기본값은 테스트용 Mailpit입니다. 실제 메일 초대와 매직링크 로그인을 받으려면 SMTP 제공자 자격증명이 필요합니다.

### Gmail 또는 Google Workspace

Google 계정에 2단계 인증을 켠 뒤 앱 비밀번호를 만듭니다. 일반 계정/Workspace 모두 SMTP 인증에는 Google Cloud OAuth 클라이언트가 아니라 Gmail 앱 비밀번호 또는 Workspace SMTP relay 설정이 필요합니다.

```bash
./configure-smtp.sh gmail your.email@gmail.com 'abcd efgh ijkl mnop' 'Outline <your.email@gmail.com>'
./send-test-login-email.sh your.email@gmail.com
```

서버에서 대신 보낼 때는 토큰이 요청 IP에 묶이므로 노트북 IP를 두 번째 인자로 넘깁니다.

```bash
./send-test-login-email.sh your.email@gmail.com CLIENT_IP
```

앱 비밀번호의 공백은 스크립트가 제거합니다.

### SendGrid

SendGrid에서 Mail 권한이 있는 API key를 만들고, 인증된 발신자 주소 또는 도메인을 준비합니다.

```bash
./configure-smtp.sh sendgrid 'SG.xxxxxx' 'Outline <noreply@example.com>'
./send-test-login-email.sh you@example.com
```

### Custom SMTP

```bash
./configure-smtp.sh custom smtp.example.com 587 smtp-user smtp-password 'Outline <noreply@example.com>' false
./send-test-login-email.sh you@example.com
```

- `secure=false`: 보통 587 + STARTTLS
- `secure=true`: 보통 465 + implicit TLS

## 빈 메일 우회

학교 메일 클라이언트에서 Outline 기본 템플릿이 빈 화면처럼 보이면 단순 본문 링크 메일을 보낼 수 있습니다. 두 번째 인자는 링크를 열 노트북의 Tailscale/LAN IP입니다.

```bash
./send-plain-login-link.sh you@example.com CLIENT_IP
```

## 자동 로그인 메일

이 로컬 스택은 Outline 기본 동작을 패치해서, 로그인 화면에 아직 등록되지 않은 이메일을 입력해도 `member` 사용자로 자동 생성하고 매직링크 메일을 보냅니다. 로그인 메일은 학교/Gmail 클라이언트에서 빈 본문으로 보이지 않도록 단순 HTML/텍스트 본문으로 발송합니다. 운영 공개 서비스로 열 때는 스팸/무단 가입 위험이 있으므로 이 패치를 제거하거나 도메인 제한을 추가하세요.

## 이메일 초대

관리자 계정이 있고 SMTP가 설정되어 있으면 실제 초대 메일이 발송됩니다.

```bash
./invite-account.sh alice@example.com --name "Alice Kim" --inviter admin@example.com
```

사용 가능한 옵션:

- `--role admin|member|viewer`: 초대할 Outline 권한
- `--inviter admin@example.com`: 특정 기존 관리자 계정으로 초대
- `--team-name NAME`: 팀이 여러 개일 때 대상 팀 지정
- `--no-email`: 메일 발송 없이 초대 레코드만 생성

## Google 로그인 OAuth

메일 발송에는 OAuth가 필요하지 않습니다. Google OAuth는 사용자가 "Google로 로그인" 버튼으로 Outline에 들어오게 할 때만 필요합니다.

Outline 공식 Google auth 문서 기준으로 Google OAuth provider는 Google Workspace 사용 시 지원됩니다. 설정 순서는 다음과 같습니다.

1. Google Cloud Console에서 프로젝트를 만들거나 선택합니다.
2. OAuth consent screen을 설정합니다. Workspace라면 Internal을 선택합니다.
3. Credentials에서 OAuth Client ID를 만들고 Application type은 Web application으로 선택합니다.
4. Authorized JavaScript origins에 Outline 공개 URL을 넣습니다.
   - `http://SERVER_IP:8081`
   - 운영 도메인 사용 시 `https://wiki.example.com`
5. Authorized redirect URIs에 callback URL을 넣습니다.
   - `http://SERVER_IP:8081/auth/google.callback`
   - 운영 도메인 사용 시 `https://wiki.example.com/auth/google.callback`
6. 발급된 값을 `outline.env`에 넣고 재시작합니다.

```dotenv
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

```bash
docker compose --env-file outline.env up -d --force-recreate outline
```

Google Workspace가 아니라면 Google OAuth 대신 이메일 로그인, SendGrid/Gmail SMTP, 또는 OIDC 제공자 사용을 권장합니다.

## 회의 전사(STT) 서비스

Electron 클라이언트의 회의 녹음 전사를 위해 `stt` 서비스(GPU)가 스택에 포함되어 있습니다. 소스는 `./stt-server/`이고, 내부 Caddy가 `/stt` 경로(WebSocket)를 `stt:8765`로 라우팅합니다. 외부 nginx는 `location /` 전체를 프록시하므로 별도 설정 없이 `wss://wiki.example.com/stt`로 접근됩니다.

커스텀 API 라우트는 `gateway/Caddyfile`의 커스텀 API 라우트 섹션 한 곳에서 관리합니다. 새 서비스(예: 회의 요약)를 추가할 때는 그 섹션에 handle 블록을 추가하고, 클라이언트의 `outline-electron-client/src/shared/endpoints.ts`에 같은 경로를 등록하면 됩니다.

```bash
docker compose --env-file outline.env build stt
docker compose --env-file outline.env up -d stt
```

엔진은 `STT_ENGINE`으로 선택합니다 (기본 `qwen3-asr`).

- `qwen3-asr`: Qwen3-ASR-1.7B (bf16, VRAM 약 4.8GB). 한국어 최적 추론 파라미터(`max_new_tokens=512`, `temperature=0.0`, `repetition_penalty=1.0`)가 기본 적용되어 있습니다.
- `whisper`: faster-whisper `large-v3-turbo` (VRAM 약 2.4GB). `WHISPER_MODEL`, `WHISPER_DEVICE`, `WHISPER_COMPUTE`로 조정.

모델 캐시는 `stt_models` 볼륨에 저장되어 첫 기동 시에만 다운로드합니다.

주의: `gateway/Caddyfile`은 단일 파일 바인드 마운트라서 파일을 수정하면 컨테이너 안에는 반영되지 않습니다(inode 교체). Caddyfile 수정 후에는 반드시 `docker compose --env-file outline.env up -d --force-recreate gateway`로 컨테이너를 재생성하세요.

## 운영 메모

이미지를 고정하려면 `OUTLINE_IMAGE`를 예를 들어 `docker.getoutline.com/outlinewiki/outline:1.8.1`처럼 태그로 고정하세요. 공식 문서는 `latest` 대신 버전 핀을 권장합니다.

백업 예시:

```bash
mkdir -p backups
docker compose --env-file outline.env exec -T outline-db pg_dump -U outline outline > backups/outline.sql
```

데이터를 모두 지우고 초기화:

```bash
docker compose --env-file outline.env down -v
```

이 명령은 데이터베이스, Redis, 업로드 파일, Caddy 볼륨을 모두 삭제합니다.
