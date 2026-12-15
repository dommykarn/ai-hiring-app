// Resume file -> text with LangChain document loaders (thesis 3.3 "Document ingestion"). Optional: returns null when the
// packages are not installed, and the server then uses the browser-extracted PDF text / the built-in .docx reader.
//   npm install @langchain/community pdf-parse mammoth
let warned = false;
export async function loadWithLangChain(buf, ext) {
  try {
    if (ext === 'pdf') {
      const { PDFLoader } = await import('@langchain/community/document_loaders/fs/pdf');
      const docs = await new PDFLoader(new Blob([buf], { type: 'application/pdf' }), { splitPages: false }).load();
      return docs.map((d) => d.pageContent).join('\n').trim();
    }
    if (ext === 'docx') {
      const { DocxLoader } = await import('@langchain/community/document_loaders/fs/docx');
      const docs = await new DocxLoader(new Blob([buf])).load();
      return docs.map((d) => d.pageContent).join('\n').trim();
    }
  } catch (e) {
    if (!warned) { warned = true; console.warn(`LangChain document loaders unavailable (${e.code || e.message}); using built-in readers.`); }
  }
  return null;
}
