import type { ReviewClient } from "./client";
import { element } from "./widget-elements";

/** Объединяет параллельные загрузки снимка в пределах сессии виджета. */
export function createSnapshots(client: ReviewClient, signal: AbortSignal) {
  const blobUrls = new Map<string, string>();
  const imageRequests = new Map<string, Promise<string>>();
  function clearImages() {
    for (const url of blobUrls.values()) URL.revokeObjectURL(url);
    blobUrls.clear();
    imageRequests.clear();
  }
  function image(id: string) {
    const link = element("a", "", "snapshot");
    link.target = "_blank";
    link.rel = "noreferrer";
    link.setAttribute("aria-label", "Открыть снимок");
    const node = element("img");
    node.alt = "Снимок интерфейса";
    node.loading = "lazy";
    node.decoding = "async";
    link.append(node);
    const open = (url: string) => {
      link.href = url;
      node.src = url;
    };
    const cached = blobUrls.get(id);
    if (cached) {
      open(cached);
      return link;
    }
    let pending = imageRequests.get(id);
    if (!pending) {
      const request = client
        .image(id, signal)
        .then((blob) => {
          if (imageRequests.get(id) !== request)
            throw new Error("Сессия снимка завершилась");
          const url = URL.createObjectURL(blob);
          blobUrls.set(id, url);
          return url;
        })
        .finally(() => {
          if (imageRequests.get(id) === request) imageRequests.delete(id);
        });
      imageRequests.set(id, request);
      pending = request;
    }
    void pending.then(open).catch(() => {
      link.replaceWith(element("span", "Снимок недоступен", "muted"));
    });
    return link;
  }
  return { image, clearImages };
}
