import { useEffect, useState } from "react";
import { FileText, Plus, Search, Trash2 } from "lucide-react";
import { ApiError, apiRequest } from "../api/client";
import type { DocSummary, Project, SearchHit } from "../api/types";
import { MarkdownView } from "../components/MarkdownView";
import { useI18n } from "../i18n";

interface Props {
  project: Project;
  refreshTick: number;
}

const DOC_TYPES = ["idea", "architecture", "spec", "adr", "note", "runbook"] as const;

export function KnowledgePage({ project, refreshTick }: Props) {
  const { t } = useI18n();
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"edit" | "preview">("preview");

  // Editor state
  const [path, setPath] = useState("");
  const [title, setTitle] = useState("");
  const [docType, setDocType] = useState<string>("note");
  const [tags, setTags] = useState("");
  const [contentMd, setContentMd] = useState("");
  const [version, setVersion] = useState<number | null>(null);
  const [changeSummary, setChangeSummary] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);

  // Search state
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  const loadList = async (autoSelectFirst = false) => {
    const items = await apiRequest<DocSummary[]>(`/api/projects/${project.slug}/documents`);
    setDocs(items);
    if (autoSelectFirst && items.length > 0) {
      void loadDoc(items[0].path);
    }
  };

  const loadDoc = async (docPath: string) => {
    const doc = await apiRequest<DocSummary>(
      `/api/projects/${project.slug}/documents/item?path=${encodeURIComponent(docPath)}`
    );
    setSelectedPath(doc.path);
    setPath(doc.path);
    setTitle(doc.title);
    setDocType(doc.doc_type);
    setTags(doc.tags.join(", "));
    setContentMd(doc.content_md || "");
    setVersion(doc.version);
    setChangeSummary("");
    setConflict(false);
  };

  useEffect(() => {
    setSelectedPath(null);
    setHits(null);
    void loadList(true);
  }, [project.slug]);

  useEffect(() => {
    if (refreshTick > 0) {
      void loadList(false);
    }
  }, [refreshTick]);

  const startNewDoc = () => {
    setSelectedPath("__new__");
    setPath("notes/new-note.md");
    setTitle("New Note");
    setDocType("note");
    setTags("");
    setContentMd("# New Note\n\n");
    setVersion(null);
    setChangeSummary("");
    setConflict(false);
    setViewMode("edit");
  };

  const handleSave = async () => {
    if (!path.trim() || !title.trim()) return;
    setSaving(true);
    setConflict(false);
    try {
      const saved = await apiRequest<DocSummary>(`/api/projects/${project.slug}/documents/item`, {
        method: "PUT",
        body: JSON.stringify({
          path: path.trim(),
          title: title.trim(),
          doc_type: docType,
          content_md: contentMd,
          tags: tags
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
          expected_version: version,
          change_summary: changeSummary,
        }),
      });
      setSelectedPath(saved.path);
      setVersion(saved.version);
      setChangeSummary("");
      await loadList();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedPath || selectedPath === "__new__") return;
    await apiRequest(
      `/api/projects/${project.slug}/documents/item?path=${encodeURIComponent(selectedPath)}`,
      { method: "DELETE" }
    );
    setSelectedPath(null);
    setContentMd("");
    await loadList(true);
  };

  const runSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) {
      setHits(null);
      return;
    }
    const res = await apiRequest<{ results: SearchHit[] }>(`/api/projects/${project.slug}/search`, {
      method: "POST",
      body: JSON.stringify({ query: query.trim(), limit: 10 }),
    });
    setHits(res.results);
  };

  return (
    <div className="space-y-4">
      <form onSubmit={runSearch} className="flex gap-2">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[#656B76]"
            strokeWidth={1.5}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.knowledge.searchPlaceholder}
            className="w-full border border-[#262A33] bg-[#121418] py-1.5 pr-3 pl-8 text-xs text-[#EDEDEF] placeholder-[#656B76] focus:border-[#3A404D] focus:outline-none"
          />
        </div>
        <button
          type="submit"
          className="bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] cursor-pointer"
        >
          {t.common.search}
        </button>
        {hits !== null && (
          <button
            type="button"
            onClick={() => {
              setHits(null);
              setQuery("");
            }}
            className="border border-[#262A33] bg-[#191C22] px-3 py-1.5 text-xs text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
          >
            {t.knowledge.clearSearch}
          </button>
        )}
      </form>

      {hits !== null && (
        <div className="border border-[#262A33] bg-[#121418] p-3">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.knowledge.searchResults} ({hits.length})
          </div>
          <div className="space-y-2">
            {hits.map((h) => (
              <button
                key={h.chunk_id}
                type="button"
                onClick={() => {
                  void loadDoc(h.path);
                  setViewMode("preview");
                }}
                className="block w-full border border-[#262A33] bg-[#0C0D10] p-2.5 text-left hover:border-[#3A404D] cursor-pointer"
              >
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="text-[#EDEDEF]">
                    {h.path} <span className="text-[#656B76]">({h.doc_type})</span>
                  </span>
                  <span className="text-[#9A9FA8]">
                    {t.knowledge.score}: {h.score.toFixed(4)}
                  </span>
                </div>
                <div className="mt-1 text-xs text-[#9A9FA8] line-clamp-2">{h.excerpt}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
        <div className="border border-[#262A33] bg-[#121418]">
          <div className="flex items-center justify-between border-b border-[#262A33] px-3 py-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
              {t.nav.knowledge}
            </span>
            {project.my_role !== "viewer" && (
              <button
                type="button"
                onClick={startNewDoc}
                className="inline-flex items-center gap-1 border border-[#262A33] bg-[#191C22] px-2 py-1 text-[11px] text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
              >
                <Plus className="h-3 w-3" strokeWidth={1.5} />
                {t.knowledge.newDoc}
              </button>
            )}
          </div>
          <div className="max-h-[580px] divide-y divide-[#262A33] overflow-y-auto">
            {docs.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => void loadDoc(d.path)}
                className={`flex w-full items-start gap-2 px-3 py-2 text-left cursor-pointer ${
                  selectedPath === d.path ? "bg-[#191C22]" : "hover:bg-[#191C22]/60"
                }`}
              >
                <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#656B76]" strokeWidth={1.5} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-[#EDEDEF]">{d.title}</div>
                  <div className="truncate font-mono text-[11px] text-[#656B76]">
                    {d.path} · v{d.version}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="border border-[#262A33] bg-[#121418] lg:col-span-3">
          {!selectedPath ? (
            <div className="p-8 text-center text-xs text-[#656B76]">{t.knowledge.selectDoc}</div>
          ) : (
            <div className="flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262A33] px-4 py-2.5">
                <div className="flex items-center gap-2 font-mono text-xs text-[#9A9FA8]">
                  <span>{path}</span>
                  {version !== null && (
                    <span className="border border-[#262A33] bg-[#0C0D10] px-1.5 py-0.5 text-[11px] text-[#EDEDEF]">
                      v{version}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setViewMode("preview")}
                    className={`border px-2.5 py-1 text-xs cursor-pointer ${
                      viewMode === "preview"
                        ? "border-[#EDEDEF] bg-[#EDEDEF] text-[#0C0D10] font-medium"
                        : "border-[#262A33] bg-[#191C22] text-[#9A9FA8]"
                    }`}
                  >
                    {t.common.preview}
                  </button>
                  {project.my_role !== "viewer" && (
                    <>
                      <button
                        type="button"
                        onClick={() => setViewMode("edit")}
                        className={`border px-2.5 py-1 text-xs cursor-pointer ${
                          viewMode === "edit"
                            ? "border-[#EDEDEF] bg-[#EDEDEF] text-[#0C0D10] font-medium"
                            : "border-[#262A33] bg-[#191C22] text-[#9A9FA8]"
                        }`}
                      >
                        {t.common.edit}
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleSave}
                        className="bg-[#EDEDEF] px-3 py-1 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] disabled:opacity-50 cursor-pointer"
                      >
                        {saving ? t.common.saving : t.common.save}
                      </button>
                      {selectedPath !== "__new__" && (
                        <button
                          type="button"
                          onClick={handleDelete}
                          className="border border-[#262A33] bg-[#191C22] p-1 text-[#9A9FA8] hover:border-[#B84A4A] hover:text-[#B84A4A] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {conflict && (
                <div className="flex items-center justify-between border-b border-[#B84A4A] bg-[#191C22] px-4 py-2 text-xs text-[#B84A4A]">
                  <span>{t.knowledge.conflictWarning}</span>
                  <button
                    type="button"
                    onClick={() => selectedPath !== "__new__" && void loadDoc(selectedPath)}
                    className="underline cursor-pointer"
                  >
                    {t.common.refresh}
                  </button>
                </div>
              )}

              {viewMode === "edit" ? (
                <div className="space-y-3 p-4">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9A9FA8]">
                        {t.knowledge.path}
                      </label>
                      <input
                        type="text"
                        value={path}
                        onChange={(e) => setPath(e.target.value)}
                        className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9A9FA8]">
                        {t.knowledge.title}
                      </label>
                      <input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9A9FA8]">
                        {t.knowledge.docType}
                      </label>
                      <select
                        value={docType}
                        onChange={(e) => setDocType(e.target.value)}
                        className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
                      >
                        {DOC_TYPES.map((dt) => (
                          <option key={dt} value={dt}>
                            {dt}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      value={tags}
                      onChange={(e) => setTags(e.target.value)}
                      placeholder={t.knowledge.tags}
                      className="border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] placeholder-[#656B76]"
                    />
                    <input
                      type="text"
                      value={changeSummary}
                      onChange={(e) => setChangeSummary(e.target.value)}
                      placeholder={t.knowledge.changeSummary}
                      className="border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] placeholder-[#656B76]"
                    />
                  </div>
                  <textarea
                    value={contentMd}
                    onChange={(e) => setContentMd(e.target.value)}
                    rows={18}
                    className="w-full border border-[#262A33] bg-[#0C0D10] p-3 font-mono text-xs text-[#EDEDEF] focus:border-[#3A404D] focus:outline-none"
                  />
                </div>
              ) : (
                <div className="p-5">
                  <div className="mb-3 flex flex-wrap items-center gap-2 border-b border-[#262A33] pb-2">
                    <h2 className="text-base font-semibold text-[#EDEDEF]">{title}</h2>
                    <span className="border border-[#262A33] bg-[#0C0D10] px-1.5 py-0.5 font-mono text-[11px] uppercase text-[#9A9FA8]">
                      {docType}
                    </span>
                    {tags
                      .split(",")
                      .map((x) => x.trim())
                      .filter(Boolean)
                      .map((tg) => (
                        <span
                          key={tg}
                          className="border border-[#262A33] bg-[#191C22] px-1.5 py-0.5 font-mono text-[11px] text-[#9A9FA8]"
                        >
                          {tg}
                        </span>
                      ))}
                  </div>
                  <MarkdownView content={contentMd} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
