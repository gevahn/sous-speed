export async function shareText(
  name: string,
  content: string,
  summary?: string,
) {
  try {
    const file = new File([content], name, {
      type: name.endsWith(".csv") ? "text/csv" : "text/plain",
    });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return "Shared";
    }
    if (summary && navigator.share) {
      await navigator.share({ text: summary });
      return "Summary shared";
    }
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError")
      return "Share cancelled";
  }
  return summary ? "Use Copy summary or Save" : "Use Download instead";
}
