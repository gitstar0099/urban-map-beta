# 도시분석 AI 지도 웹판

Android 앱과 별도로 운영하는 GitHub Pages용 정적 웹판입니다. 공개 저장소에는 public 폴더 안의 파일만 올립니다. 사용자별 브이월드 인증키는 각자 화면에서 입력하고, 탭이 닫히거나 페이지를 새로고침하면 지워집니다. 지도 표시 설정은 브라우저에 저장합니다.

## GitHub Pages

1. 웹판 전용 공개 저장소 urban-map-beta의 main 브랜치 루트에 public 폴더의 내용(숨김 파일 .nojekyll 포함)을 올립니다.
2. Settings → Pages → Deploy from a branch에서 main과 /(root)를 선택합니다.
3. 브이월드의 웹용 인증키 신청·관리에서 배포 주소를 등록합니다. 배경지도·검색·WMS·3D 지도(WebGL) 이용 권한을 확인합니다.
4. 사이트를 내리려면 Settings → Pages → Unpublish site를 선택합니다. 저장소를 비공개로 전환해도 GitHub Free에서는 게시가 중단됩니다.

## 브이월드 3D

GitHub Pages에서 브이월드 공식 3D API를 직접 실행합니다. 3D 지형과 건물에는 현재 Pages 주소가 등록된 브이월드 웹용 인증키와 3D 지도(WebGL) 권한이 필요합니다. 3D에서 두 손가락을 좌우로 밀면 화면이 이동하고, 세로로 밀면 화면이 기울고, 두 손가락을 비틀면 회전합니다.

## 선택 사항인 데이터 연결 서버

검색과 2D 배경지도, WMS 원본, 3D 지형과 건물은 브이월드에 직접 연결합니다. WFS·범례·목록 또는 3D 위에 표시하는 WMS 주제도에 브라우저 읽기 제한이 적용될 경우 Cloudflare Worker를 연결할 수 있습니다. Worker에는 API 키를 저장하지 않습니다.

1. Cloudflare Workers 무료 계정에서 이 폴더의 wrangler.json을 사용해 배포합니다. 저장소나 도메인이 다른 경우 PAGE_URL을 실제 Pages 주소로 바꿉니다. 마지막 슬래시를 포함합니다.
2. 배포가 완료되면 public/web-config.js의 relay 값에 발급받은 https://...workers.dev 주소를 입력하고 Pages를 다시 배포합니다.
3. 브이월드 3D WebGL 권한과 키에 등록된 주소를 확인합니다. 3D 구성요소 요청이 배포 도메인에서 인증되어야 합니다. 인증이 거절되면 브이월드에서 Pages 주소 및 Worker 주소의 등록 조건을 확인합니다.
4. 무료 Worker 한도는 계정당 하루 10만 요청입니다. 2D 배경, 2D WMS 원본 및 검색은 Worker 한도를 소비하지 않습니다.
5. 사이트와 연결 서버를 모두 내리려면 Pages 게시를 중단하고 Cloudflare에서 Worker의 workers.dev 공개 주소를 끕니다.

배포 명령은 이 폴더에서 `npx wrangler login`과 `npx wrangler deploy`를 실행합니다. 인증키는 브라우저에서 입력하며 GitHub 파일이나 Cloudflare 환경변수에 넣을 필요가 없습니다.

## 웹판 사용 범위

지번·도로명·지명 검색, 2D 및 3D 주제도, 거리·면적·반경 측정, 직접 그린 구역계와 WGS84 GeoJSON 업로드를 지원합니다. 웹판의 공유 버튼은 현재 2D 지도 위치의 URL을 공유합니다. Android 앱은 SHP ZIP 구역계와 지도 이미지 공유를 지원합니다.

지도·건물 자료 © 공간정보 오픈플랫폼(브이월드). Leaflet 고지는 public/vendor/leaflet/LICENSE에 있습니다.

[GitHub Pages 안내](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site) · [브이월드 인증키 안내](https://spacen.or.kr/business/vworld) · [Cloudflare Workers 무료 한도](https://developers.cloudflare.com/workers/platform/limits/#daily-requests)

