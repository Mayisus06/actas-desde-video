import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";

const rootDir = process.cwd();
const preferredPort = Number(process.env.PORT ?? 5173);
const publicDir = fs.existsSync(path.join(rootDir, "dist")) ? path.join(rootDir, "dist") : rootDir;
const mediaDir = path.join(rootDir, "media");
const processedDir = path.join(rootDir, "processed");
const workflowPath = path.join(rootDir, "workflow.js");
const localPython = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Python", "Python312", "python.exe");

await fs.promises.mkdir(mediaDir, { recursive: true });
await fs.promises.mkdir(processedDir, { recursive: true });

const jobs = new Map();

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8"
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host}`);

  if (request.method === "GET" && url.pathname === "/api/media") {
    await sendMediaList(response);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/status") {
    await sendStatus(response);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/process") {
    await startProcessing(request, response);
    return;
  }

  if (url.pathname.startsWith("/files/")) {
    await sendManagedFile(url.pathname, response);
    return;
  }

  await sendStaticFile(url.pathname, response);
});

startServer(preferredPort);

async function sendMediaList(response) {
  const entries = await fs.promises.readdir(mediaDir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }

    const fullPath = path.join(mediaDir, entry.name);
    const stats = await fs.promises.stat(fullPath);
    const kind = getMediaKind(entry.name);

    if (!kind) {
      continue;
    }

    const itemId = slugify(entry.name);
    const itemOutputDir = path.join(processedDir, itemId);
    const assets = getAssetSummary(itemOutputDir, itemId, entry.name);

    files.push({
      id: itemId,
      name: entry.name,
      size: stats.size,
      kind,
      updatedAt: stats.mtime.toISOString(),
      sourceUrl: `/files/media/${encodeURIComponent(entry.name)}`,
      assets
    });
  }

  files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  sendJson(response, 200, { files });
}

async function sendStatus(response) {
  for (const job of jobs.values()) {
    const progressPath = path.join(processedDir, job.id, "progress.json");
    const progress = readProgress(progressPath);
    if (progress) {
      job.progress = progress;
    }
  }

  sendJson(response, 200, {
    jobs: Array.from(jobs.values()).map((job) => ({
      id: job.id,
      fileName: job.fileName,
      status: job.status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt ?? null,
      error: job.error ?? null,
      progress: job.progress ?? null
    }))
  });
}

async function startProcessing(request, response) {
  const body = await readJson(request);
  const fileName = body?.fileName;

  if (!fileName || typeof fileName !== "string") {
    sendJson(response, 400, { error: "Falta fileName." });
    return;
  }

  const safeName = path.basename(fileName);
  const inputPath = path.join(mediaDir, safeName);

  if (!fs.existsSync(inputPath)) {
    sendJson(response, 404, { error: "No encontre el archivo seleccionado en media/." });
    return;
  }

  const itemId = slugify(safeName);
  const outputDir = path.join(processedDir, itemId);
  const actaPath = path.join(outputDir, "ACTA.md");
  const pdfPath = path.join(outputDir, "ACTA.pdf");
  const logPath = path.join(outputDir, "process.log");
  const errPath = path.join(outputDir, "process.err.log");
  const progressPath = path.join(outputDir, "progress.json");

  await fs.promises.mkdir(outputDir, { recursive: true });

  const existingJob = jobs.get(itemId);
  if (existingJob?.status === "running") {
    sendJson(response, 409, { error: "Ese archivo ya se esta procesando." });
    return;
  }

  const stdout = fs.openSync(logPath, "a");
  const stderr = fs.openSync(errPath, "a");
  const child = spawn(
    "node",
    [workflowPath, inputPath, "--outputDir", outputDir, "--acta", actaPath, "--pdf", pdfPath, "--progress", progressPath],
    {
      cwd: rootDir,
      stdio: ["ignore", stdout, stderr],
      env: getProcessEnv()
    }
  );

  const job = {
    id: itemId,
    fileName: safeName,
    status: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    progress: {
      stage: "starting",
      percent: 1,
      processedSeconds: 0,
      totalSeconds: null,
      message: "Preparando proceso..."
    }
  };

  jobs.set(itemId, job);

  child.on("close", (code) => {
    job.status = code === 0 ? "completed" : "failed";
    job.finishedAt = new Date().toISOString();
    job.error = code === 0 ? null : `workflow.js termino con codigo ${code}`;
    const progress = readProgress(progressPath);
    if (progress) {
      job.progress = progress;
    }
    fs.closeSync(stdout);
    fs.closeSync(stderr);
  });

  child.on("error", (error) => {
    job.status = "failed";
    job.finishedAt = new Date().toISOString();
    job.error = error.message;
    fs.closeSync(stdout);
    fs.closeSync(stderr);
  });

  sendJson(response, 202, {
    accepted: true,
    job: {
      id: job.id,
      fileName: job.fileName,
      status: job.status,
      startedAt: job.startedAt,
      progress: job.progress
    }
  });
}

async function sendManagedFile(pathname, response) {
  const relativePath = pathname.replace(/^\/files\//, "");
  const decoded = decodeURIComponent(relativePath);
  const filePath = path.normalize(path.join(rootDir, decoded));

  if (!filePath.startsWith(mediaDir) && !filePath.startsWith(processedDir)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  response.writeHead(200, {
    "Content-Type": mimeTypes[extension] ?? "application/octet-stream"
  });

  fs.createReadStream(filePath).pipe(response);
}

async function sendStaticFile(pathname, response) {
  const safePathname = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(publicDir, safePathname));

  if (!filePath.startsWith(publicDir)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  response.writeHead(200, {
    "Content-Type": mimeTypes[extension] ?? "application/octet-stream"
  });

  fs.createReadStream(filePath).pipe(response);
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return null;
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function getMediaKind(fileName) {
  const extension = path.extname(fileName).toLowerCase();

  if ([".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"].includes(extension)) {
    return "video";
  }

  if ([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"].includes(extension)) {
    return "audio";
  }

  return null;
}

function slugify(fileName) {
  return fileName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function getAssetSummary(outputDir, itemId, fileName) {
  const audioPath = path.join(outputDir, "audio.mp3");
  const transcriptPath = path.join(outputDir, "transcript.txt");
  const actaPath = path.join(outputDir, "ACTA.md");
  const pdfPath = path.join(outputDir, "ACTA.pdf");
  const logPath = path.join(outputDir, "process.log");
  const errPath = path.join(outputDir, "process.err.log");
  const progressPath = path.join(outputDir, "progress.json");
  const activeJob = jobs.get(itemId);
  const progress = readProgress(progressPath) ?? activeJob?.progress ?? null;

  return {
    audioUrl: fs.existsSync(audioPath) ? `/files/${path.relative(rootDir, audioPath).replaceAll("\\", "/")}` : null,
    transcriptUrl: fs.existsSync(transcriptPath) ? `/files/${path.relative(rootDir, transcriptPath).replaceAll("\\", "/")}` : null,
    actaUrl: fs.existsSync(actaPath) ? `/files/${path.relative(rootDir, actaPath).replaceAll("\\", "/")}` : null,
    pdfUrl: fs.existsSync(pdfPath) ? `/files/${path.relative(rootDir, pdfPath).replaceAll("\\", "/")}` : null,
    logUrl: fs.existsSync(logPath) ? `/files/${path.relative(rootDir, logPath).replaceAll("\\", "/")}` : null,
    errUrl: fs.existsSync(errPath) ? `/files/${path.relative(rootDir, errPath).replaceAll("\\", "/")}` : null,
    status: activeJob?.status ?? (fs.existsSync(pdfPath) ? "completed" : "idle"),
    sourceName: fileName,
    progress
  };
}

function readProgress(progressPath) {
  if (!fs.existsSync(progressPath)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(progressPath, "utf8"));
  } catch {
    return null;
  }
}

function getProcessEnv() {
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "Path";
  const values = [process.env[pathKey] ?? ""];

  if (localPython) {
    values.unshift(path.dirname(localPython));
    values.unshift(path.join(path.dirname(localPython), "Scripts"));
  }

  return {
    ...process.env,
    [pathKey]: values.join(path.delimiter)
  };
}

function startServer(port) {
  server.once("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.log(`Puerto ${port} ocupado, probando ${port + 1}...`);
      startServer(port + 1);
      return;
    }

    throw error;
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(`Pantalla lista en http://127.0.0.1:${port}/`);
  });
}
