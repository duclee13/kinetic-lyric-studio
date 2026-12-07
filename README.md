# Kinetic Lyric Studio (3 Modes + 100% GitHub Actions Cloud Render)

Ứng dụng biên tập & xuất video **Kinetic Typography tiếng Việt** theo kiến trúc **AI Đạo diễn → `script.json` → GitHub Actions Ubuntu VM Render MP4** (0% tải render trên máy local, không cần Secret hay API Key).

## 3 Chế độ Render (`meta.mode`)

1. **`overlay` (Share Text Overlay nền đen thuần `#000000`)**
   - Tối ưu hòa trộn `Screen` / `Lighten` trên CapCut & Alight Motion.
   - Hạt sao/bụi trắng deterministic trôi chậm từ dưới lên (`vy ≈ -8.5 px/s` ở 576p).
   - Bố cục vùng **Ping-Pong** (`full`, `center`, `left`, `right`), chữ lồng nhiều kích cỡ và ký hiệu `( ... )`, `[ ... ]`, `<< >>`, `||`, `(x2)`.
   - Hiệu ứng: Multi-layer Outer Glow, `pop`, `fade`, `scale-pop`, `slide-up`, `wipe-ltr` biên mềm, `cross-fade`, `blink`, thay chữ tại chỗ (In-place Replace), màu nhấn câu kết `#D1E8CE`.

2. **`aesthetic` (Video nhạc 2 pha / POV Khung Kính Bo Góc)**
   - Kết hợp Pha 1 **Rap Kinetic FX** (`glitch-wave`, `rgb-split`, `whip-blur`, `motionBlur`) và Pha 2 **Khung kính bo góc (`glassFrame`)** + **Sparkle Diamonds** (kèm icon sao đổi màu góc dưới trái) + **Light Leak**.
   - Hiệu ứng chữ đặc trưng: `dual-layer` (chữ script không dấu phát sáng lớp dưới + chữ serif trắng có dấu sắc nét lớp trên) và `letter-shatter` (vỡ từng ký tự xoay vòng tan biến).
   - Nếu có `bg.mp4` hoặc `bg.jpg` trong `render-jobs/<job_name>/`, Cloud VM tự động xuất kênh trong suốt RGBA và dùng FFmpeg phủ trực tiếp lên nền đã làm tối + vignette.

3. **`spotify` (Giao diện Spotify Playlist + Giọt Mưa Trên Kính)**
   - Vẽ 100% bằng Canvas 2D từ `meta.spotify.playlist[]`: cuộn nhanh danh sách dark-mode, dừng chọn `activeIndex` đổi xanh `#1DB954` + thanh Equalizer 3 cột nhảy theo nhịp.
   - Chuyển cảnh tia sáng chéo `diagonal-slash`, phủ mờ **Gaussian Blur** toàn bộ danh sách phía sau (giữ nổi bật thanh bài đang phát), vẽ lớp giọt mưa & vệt nước trượt trên kính (`raindrops`).
   - Hiển thị tiêu đề `TÊN BÀI HÁT` / `— CA SĨ —` + sao xoay nhẹ và lyric 2 dòng in hoa căn giữa (dòng 1 Trắng, dòng 2 màu nhấn có Outer Glow mạnh hiện từng từ theo nhịp), kèm tùy chọn `unblurOutro`.

## 3 Preset mẫu có sẵn

- `render-jobs/demo-overlay/script.json` (`1024×576`, `30fps`, `26.67s` — 12 cảnh Ping-Pong)
- `render-jobs/demo-aesthetic/script.json` (`780×576`, `30fps`, `20s` — 2 pha Rap Kinetic + Khung kính)
- `render-jobs/demo-spotify/script.json` (`780×576`, `30fps`, `20s` — Playlist 6 bài Việt + Mưa trên kính)

## Render MP4 trên GitHub Actions (Không tốn RAM/CPU máy local)

1. Bỏ `script.json` (kèm tùy chọn `audio.mp3`/`.wav`/`.m4a` và `bg.mp4`/`bg.jpg`) vào `render-jobs/<job_name>/`.
2. Commit & push lên GitHub repository.
3. Vào tab **Actions → Render Kinetic Lyric Video → Run workflow**:
   - Chọn `job_name`, `resolution` (`1024x576` | `780x576` | `1920x1080` | `1080x1920`), `fps` (`30` | `60`), `chunks` (`1` | `2` | `4`).
4. Tải file thành phẩm `output_<job_name>.mp4` tại mục **Artifacts** (lưu giữ 7 ngày).
