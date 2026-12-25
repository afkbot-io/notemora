import { useState, useEffect } from "react";
import { message } from "./api";
import { Notice } from "./ui";
export function Screenshot({
  projectId,
  id,
  width,
  height,
}: {
  projectId: string;
  id: string;
  width: number;
  height: number;
}) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    void fetch(`/api/v1/projects/${projectId}/attachments/${id}`, {
      credentials: "same-origin",
      signal: controller.signal,
      cache: "no-store",
      redirect: "error",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Снимок недоступен");
        const blob = await response.blob();
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(blob);
          setSrc(url);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(message(error));
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, id]);
  return error ? (
    <Notice>{error}</Notice>
  ) : src ? (
    <a href={src} target="_blank" rel="noreferrer" className="screenshot">
      <img
        src={src}
        alt="Прикреплённый снимок интерфейса"
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
      />
    </a>
  ) : (
    <p className="muted busy" role="status">
      Загружаем снимок…
    </p>
  );
}
