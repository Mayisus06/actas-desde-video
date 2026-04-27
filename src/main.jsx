import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

function App() {
  const [files, setFiles] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [status, setStatus] = useState("Cargando archivos de media...");
  const [activeJobId, setActiveJobId] = useState(null);

  useEffect(() => {
    loadFiles();
  }, []);

  useEffect(() => {
    if (!activeJobId) {
      return undefined;
    }

    const interval = setInterval(async () => {
      const response = await fetch("/api/status");
      const data = await response.json();
      const activeJob = data.jobs.find((job) => job.id === activeJobId);

      if (!activeJob) {
        return;
      }

      if (activeJob.status === "completed") {
        setStatus(`Proceso terminado para ${activeJob.fileName}.`);
        setActiveJobId(null);
        loadFiles();
      } else if (activeJob.status === "failed") {
        setStatus(`Fallo el proceso para ${activeJob.fileName}. Revisa el log.`);
        setActiveJobId(null);
        loadFiles();
      } else if (activeJob.progress?.message) {
        setStatus(activeJob.progress.message);
        setFiles((currentFiles) =>
          currentFiles.map((file) =>
            file.id === activeJob.id
              ? {
                  ...file,
                  assets: {
                    ...file.assets,
                    status: activeJob.status,
                    progress: activeJob.progress
                  }
                }
              : file
          )
        );
      }
    }, 8000);

    return () => clearInterval(interval);
  }, [activeJobId]);

  const selectedFile = useMemo(
    () => files.find((file) => file.id === selectedId) ?? null,
    [files, selectedId]
  );

  async function loadFiles() {
    fetch("/api/media")
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) {
          setStatus("No pude leer la carpeta media/.");
          return;
        }

        setFiles(data.files);
        setSelectedId((current) => current ?? data.files[0]?.id ?? null);
        setStatus(
          data.files.length > 0
            ? "Selecciona un video o audio y procesa."
            : "No hay archivos en media/. Copia tus videos o audios ahi."
        );
      })
      .catch(() => {
        setStatus("Abre esta pantalla con npm run serve.");
      });
  }

  async function processSelectedFile() {
    if (!selectedFile) {
      return;
    }

    setStatus(`Procesando ${selectedFile.name}. Esto puede tardar bastante.`);

    const response = await fetch("/api/process", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        fileName: selectedFile.name
      })
    });

    const data = await response.json();

    if (!response.ok) {
      setStatus(data.error ?? "No pude iniciar el proceso.");
      return;
    }

    setActiveJobId(data.job.id);
    await loadFiles();
  }

  return (
    <main className="page">
      <section className="appShell" aria-label="Gestor de transcripcion de actas">
        <div className="sidebar">
          <p className="eyebrow">Media</p>
          <h1>Actas desde video</h1>
          <p className="description">
            Copia tus videos o audios en la carpeta <code>media/</code> y procesalos desde aqui.
          </p>
          <p className="status">{status}</p>

          <div className="fileList">
            {files.map((file) => (
              <button
                key={file.id}
                type="button"
                className={`fileCard ${file.id === selectedId ? "selected" : ""}`}
                onClick={() => setSelectedId(file.id)}
              >
                <span className="fileName">{file.name}</span>
                <span className="fileMeta">
                  {file.kind} · {formatSize(file.size)} · {formatDate(file.updatedAt)}
                </span>
                <span className={`badge badge-${file.assets.status}`}>{labelForStatus(file.assets.status)}</span>
                {file.assets.progress ? (
                  <div className="progressWrap">
                    <div className="progressBar">
                      <div className="progressFill" style={{ width: `${file.assets.progress.percent ?? 0}%` }} />
                    </div>
                    <div className="progressMeta">
                      <span>{Math.round(file.assets.progress.percent ?? 0)}%</span>
                      <span>{formatProgressTime(file.assets.progress)}</span>
                    </div>
                  </div>
                ) : null}
              </button>
            ))}
          </div>
        </div>

        <div className="viewer">
          {selectedFile ? (
            <>
              <div className="previewPanel">
                {selectedFile.kind === "video" ? (
                  <video className="previewMedia" controls src={selectedFile.sourceUrl} />
                ) : (
                  <audio className="previewMedia audioPreview" controls src={selectedFile.sourceUrl} />
                )}
              </div>

              <div className="actionRow">
                <button
                  className="primaryButton"
                  type="button"
                  onClick={processSelectedFile}
                  disabled={activeJobId === selectedFile.id}
                >
                  {activeJobId === selectedFile.id ? "Procesando..." : "Procesar seleccionado"}
                </button>
                <a className="secondaryLink" href={selectedFile.sourceUrl} target="_blank" rel="noreferrer">
                  Abrir original
                </a>
              </div>

              <div className="assetsPanel">
                <h2>Archivos generados</h2>
                {selectedFile.assets.progress ? (
                  <div className="detailProgress">
                    <div className="detailProgressTop">
                      <strong>{selectedFile.assets.progress.message ?? "Procesando..."}</strong>
                      <span>{Math.round(selectedFile.assets.progress.percent ?? 0)}%</span>
                    </div>
                    <div className="progressBar large">
                      <div className="progressFill" style={{ width: `${selectedFile.assets.progress.percent ?? 0}%` }} />
                    </div>
                    <div className="detailProgressBottom">{formatProgressTime(selectedFile.assets.progress)}</div>
                  </div>
                ) : null}

                <div className="assetGrid">
                  <AssetLink label="Video / audio" href={selectedFile.sourceUrl} />
                  <AssetLink label="Audio extraido" href={selectedFile.assets.audioUrl} />
                  <AssetLink label="Transcripcion txt" href={selectedFile.assets.transcriptUrl} />
                  <AssetLink label="Acta markdown" href={selectedFile.assets.actaUrl} />
                  <AssetLink label="PDF final" href={selectedFile.assets.pdfUrl} highlight />
                  <AssetLink label="Log del proceso" href={selectedFile.assets.logUrl} />
                </div>
              </div>
            </>
          ) : (
            <div className="emptyState">No hay archivo seleccionado.</div>
          )}
        </div>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);

function AssetLink({ label, href, highlight = false }) {
  if (!href) {
    return (
      <div className={`assetCard ${highlight ? "highlight" : ""} disabled`}>
        <span>{label}</span>
        <strong>Pendiente</strong>
      </div>
    );
  }

  return (
    <a className={`assetCard ${highlight ? "highlight" : ""}`} href={href} target="_blank" rel="noreferrer">
      <span>{label}</span>
      <strong>Abrir</strong>
    </a>
  );
}

function formatSize(bytes) {
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value) {
  return new Date(value).toLocaleString("es-CL", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function labelForStatus(status) {
  if (status === "completed") {
    return "Listo";
  }

  if (status === "running") {
    return "Procesando";
  }

  if (status === "failed") {
    return "Error";
  }

  return "Pendiente";
}

function formatProgressTime(progress) {
  if (!progress?.processedSeconds || !progress?.totalSeconds) {
    return progress?.stage === "completed" ? "Completo" : "Sin tiempo";
  }

  return `${toClock(progress.processedSeconds)} / ${toClock(progress.totalSeconds)}`;
}

function toClock(totalSeconds) {
  const whole = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
