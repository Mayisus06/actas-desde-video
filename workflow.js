import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import { jsPDF } from "jspdf";

const args = parseArgs(process.argv.slice(2));
const inputPath = path.resolve(args.input ?? args._[0] ?? findInputFile() ?? "");
const outputDir = path.resolve(args.outputDir ?? "output");
const model = args.model;
const language = args.language ?? "Spanish";
const actaPath = path.resolve(args.acta ?? "ACTA.md");
const pdfPath = path.resolve(args.pdf ?? "ACTA.pdf");
const progressPath = path.resolve(args.progress ?? path.join(outputDir, "progress.json"));

if (!inputPath || !fs.existsSync(inputPath)) {
  fail("No encontre archivo de entrada. Usa: npm run process -- archivo.mp4");
}

await fs.promises.mkdir(outputDir, { recursive: true });

const audioPath = path.join(outputDir, "audio.mp3");
const transcriptPath = path.join(outputDir, "transcript.txt");
const totalDurationSeconds = await getMediaDuration(inputPath);

console.log(`Entrada: ${inputPath}`);
console.log(`Modelo Whisper: ${model ?? "predeterminado"}`);
console.log(`Carpeta de salida: ${outputDir}`);
console.log("");

await writeProgress({
  stage: "starting",
  percent: 1,
  processedSeconds: 0,
  totalSeconds: totalDurationSeconds,
  message: "Preparando proceso..."
});

if (isAudio(inputPath)) {
  console.log("Copiando audio...");
  await fs.promises.copyFile(inputPath, audioPath);
  await writeProgress({
    stage: "audio_ready",
    percent: 18,
    processedSeconds: totalDurationSeconds,
    totalSeconds: totalDurationSeconds,
    message: "Audio listo."
  });
} else {
  console.log("Extrayendo audio del video...");
  await extractAudio(inputPath, audioPath, totalDurationSeconds);
}

console.log("Transcribiendo con Whisper local...");
await writeProgress({
  stage: "transcribing",
  percent: 20,
  processedSeconds: 0,
  totalSeconds: totalDurationSeconds,
  message: "Iniciando transcripcion..."
});

await runWhisper(
  [
    audioPath,
    "--language",
    language,
    ...(model ? ["--model", model] : []),
    "--output_format",
    "txt",
    "--output_dir",
    outputDir
  ],
  totalDurationSeconds
);

const whisperOutput = path.join(outputDir, `${path.basename(audioPath, path.extname(audioPath))}.txt`);

if (!fs.existsSync(whisperOutput)) {
  fail(`Whisper termino, pero no encontre: ${whisperOutput}`);
}

await fs.promises.copyFile(whisperOutput, transcriptPath);

const transcript = (await fs.promises.readFile(transcriptPath, "utf8")).trim();

if (!transcript) {
  fail("La transcripcion quedo vacia.");
}

await writeActa({
  actaPath,
  inputPath,
  audioPath,
  transcriptPath,
  transcript
});

writePdf({
  pdfPath,
  inputPath,
  transcriptPath,
  transcript
});

await writeProgress({
  stage: "completed",
  percent: 100,
  processedSeconds: totalDurationSeconds,
  totalSeconds: totalDurationSeconds,
  message: "Proceso terminado."
});

console.log("");
console.log(`Acta Markdown: ${actaPath}`);
console.log(`PDF: ${pdfPath}`);
console.log(`Transcripcion: ${transcriptPath}`);

function parseArgs(argv) {
  const parsed = { _: [] };

  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];

    if (!item.startsWith("--")) {
      parsed._.push(item);
      continue;
    }

    const key = item.slice(2);
    const next = argv[i + 1];

    if (next === undefined || next.startsWith("--")) {
      parsed[key] = true;
    } else {
      parsed[key] = next;
      i += 1;
    }
  }

  return parsed;
}

function findInputFile() {
  const candidates = ["video.mp4", "audio.mp3", "input.mp4", "input.mp3"];
  return candidates.find((candidate) => fs.existsSync(path.resolve(candidate)));
}

function isAudio(filePath) {
  return [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"].includes(path.extname(filePath).toLowerCase());
}

async function extractAudio(input, output, totalSeconds) {
  if (!ffmpegPath) {
    fail("No se encontro ffmpeg-static. Ejecuta npm install.");
  }

  await runWithProgress(
    ffmpegPath,
    ["-hide_banner", "-y", "-i", input, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", output],
    {
      onStderrLine: async (line) => {
        const currentSeconds = parseFfmpegTime(line);

        if (currentSeconds === null || !totalSeconds) {
          return;
        }

        const ratio = Math.min(1, currentSeconds / totalSeconds);
        await writeProgress({
          stage: "extracting_audio",
          percent: Math.max(2, Math.round(ratio * 18)),
          processedSeconds: currentSeconds,
          totalSeconds,
          message: `Extrayendo audio... ${formatClock(currentSeconds)} / ${formatClock(totalSeconds)}`
        });
      }
    }
  );
}

function run(command, commandArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      stdio: ["ignore", "inherit", "inherit"],
      env: getProcessEnv()
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} termino con codigo ${code}`));
      }
    });
  });
}

function runWithProgress(command, commandArgs, handlers = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      env: getProcessEnv()
    });

    let stdoutBuffer = "";
    let stderrBuffer = "";

    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      stdoutBuffer += chunk.toString();
      stdoutBuffer = consumeLines(stdoutBuffer, handlers.onStdoutLine);
    });

    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      stderrBuffer += chunk.toString();
      stderrBuffer = consumeLines(stderrBuffer, handlers.onStderrLine);
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} termino con codigo ${code}`));
      }
    });
  });
}

function getProcessEnv() {
  if (!ffmpegPath) {
    return process.env;
  }

  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "Path";

  return {
    ...process.env,
    [pathKey]: `${path.dirname(ffmpegPath)}${path.delimiter}${process.env[pathKey] ?? ""}`
  };
}

async function runWhisper(whisperArgs, totalSeconds) {
  const localPython = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Python", "Python312", "python.exe");
  const candidates = [
    { command: "whisper", args: whisperArgs },
    ...(fs.existsSync(localPython) ? [{ command: localPython, args: ["-m", "whisper", ...whisperArgs] }] : []),
    { command: "python", args: ["-m", "whisper", ...whisperArgs] },
    { command: "py", args: ["-m", "whisper", ...whisperArgs] }
  ];

  let lastError;

  for (const candidate of candidates) {
    try {
      await runWithProgress(candidate.command, candidate.args, {
        onStdoutLine: async (line) => {
          const endSeconds = parseWhisperTimestamp(line);

          if (endSeconds === null || !totalSeconds) {
            return;
          }

          const ratio = Math.min(1, endSeconds / totalSeconds);
          await writeProgress({
            stage: "transcribing",
            percent: Math.max(20, 20 + Math.round(ratio * 75)),
            processedSeconds: endSeconds,
            totalSeconds,
            message: `Transcribiendo... ${formatClock(endSeconds)} / ${formatClock(totalSeconds)}`
          });
        }
      });
      return;
    } catch (error) {
      lastError = error;

      if (!["ENOENT", "EACCES"].includes(error.code)) {
        throw error;
      }
    }
  }

  throw lastError;
}

async function writeActa({ actaPath, inputPath, audioPath, transcriptPath, transcript }) {
  const content = `# Acta transcrita

**Fuente original:** \`${path.basename(inputPath)}\`

**Audio procesado:** \`${path.relative(process.cwd(), audioPath)}\`

**Archivo de transcripcion:** \`${path.relative(process.cwd(), transcriptPath)}\`

## Transcripcion

${transcript}
`;

  await fs.promises.writeFile(actaPath, content, "utf8");
}

function writePdf({ pdfPath, inputPath, transcriptPath, transcript }) {
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  const margin = 48;
  const maxWidth = pdf.internal.pageSize.getWidth() - margin * 2;
  const maxHeight = pdf.internal.pageSize.getHeight() - margin;
  let y = margin;

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(18);
  pdf.text("Acta transcrita", margin, y);

  y += 24;
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(10);
  pdf.text(`Fuente original: ${path.basename(inputPath)}`, margin, y);

  y += 15;
  pdf.text(`Transcripcion: ${path.relative(process.cwd(), transcriptPath)}`, margin, y);

  y += 30;
  pdf.setFontSize(11);

  const paragraphs = transcript.split(/\r?\n/);

  for (const paragraph of paragraphs) {
    const lines = pdf.splitTextToSize(paragraph || " ", maxWidth);

    for (const line of lines) {
      if (y > maxHeight) {
        pdf.addPage();
        y = margin;
      }

      pdf.text(line, margin, y);
      y += 15;
    }

    y += 6;
  }

  fs.writeFileSync(pdfPath, Buffer.from(pdf.output("arraybuffer")));
}

async function getMediaDuration(inputFile) {
  if (!ffmpegPath) {
    return null;
  }

  return new Promise((resolve) => {
    const child = spawn(ffmpegPath, ["-i", inputFile], {
      stdio: ["ignore", "pipe", "pipe"],
      env: getProcessEnv()
    });

    let output = "";

    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });

    child.on("close", () => {
      const match = output.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);

      if (!match) {
        resolve(null);
        return;
      }

      resolve(Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]));
    });
  });
}

async function writeProgress(progress) {
  await fs.promises.writeFile(progressPath, JSON.stringify({ ...progress, updatedAt: new Date().toISOString() }, null, 2), "utf8");
}

function consumeLines(buffer, handler) {
  if (!handler) {
    return buffer;
  }

  const lines = buffer.split(/\r?\n/);
  const pending = lines.pop() ?? "";

  for (const line of lines) {
    handler(line);
  }

  return pending;
}

function parseFfmpegTime(line) {
  const match = line.match(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);

  if (!match) {
    return null;
  }

  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function parseWhisperTimestamp(line) {
  const match = line.match(/\[\d{2}:\d{2}\.\d{3}\s+-->\s+(\d{2}):(\d{2})\.(\d{3})\]/);

  if (!match) {
    return null;
  }

  return Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 1000;
}

function formatClock(totalSeconds) {
  const whole = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
