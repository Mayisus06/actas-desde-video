# Gestor local de actas desde video o audio

Aplicación local para convertir videos/audios en:
- `audio.mp3`
- `transcript.txt`
- `ACTA.md`
- `ACTA.pdf`

## Requisitos

Instala esto una sola vez:
1. Node.js 20+ (incluye `npm`)
2. Python 3.10+ con `pip`
3. Whisper local de Python:

```powershell
pip install -U openai-whisper
```

No necesitas instalar FFmpeg manualmente para este proyecto, porque se usa `ffmpeg-static`.

## Instalación del proyecto

```powershell
npm install
```

## Cómo usar la app web

1. Copia tus videos o audios dentro de `media/`.
2. Construye la app:

```powershell
npm run build
```

3. Inicia el servidor:

```powershell
npm run serve
```

4. Abre en el navegador la URL mostrada en terminal, normalmente:

```text
http://127.0.0.1:5173/
```

## Formatos soportados

- Video: `mp4`, `mov`, `mkv`, `webm`, `avi`, `m4v`
- Audio: `mp3`, `wav`, `m4a`, `aac`, `ogg`, `flac`

## Salida por archivo procesado

Cada archivo queda en:

```text
processed/<nombre-del-archivo>/
```

Archivos generados:
- `audio.mp3`
- `transcript.txt`
- `ACTA.md`
- `ACTA.pdf`
- `process.log`
- `process.err.log`

## Uso por terminal (opcional)

```powershell
npm run process -- "media\\mi-video.mp4"
```
