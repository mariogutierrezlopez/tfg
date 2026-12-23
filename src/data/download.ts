export function download(name: string, content: string | Uint8Array<ArrayBuffer>[], type: string) {
  const url = URL.createObjectURL(new Blob(typeof content === "string" ? [content] : content, { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const slug = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "escenario";
