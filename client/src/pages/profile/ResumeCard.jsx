import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { Download, FileText, Sparkles, Trash2, Upload, Eye } from 'lucide-react';
import { Badge, Button, Card, CardHeader, EmptyState } from '../../components/ui/index.jsx';
import Modal from '../../components/shared/Modal.jsx';
import { profileApi } from '../../api/profile.js';
import { useToast } from '../../context/ToastContext.jsx';
import { formatDate } from '../../lib/format.js';
import ExtractReviewModal from './ExtractReviewModal.jsx';
import { RESUME_MAX_LABEL, resumeFileProblem } from '../../lib/resumeUpload.js';

export default function ResumeCard({ resumes, onResumesChange, onProfileImported, aiConsent }) {
  const toast = useToast();
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [extractingId, setExtractingId] = useState(null);
  const [proposal, setProposal] = useState(null);
  const [preview, setPreview] = useState(null);

  async function upload(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = resumeFileProblem(file);
    if (problem) return toast.error(problem);
    setUploading(true);
    try {
      const r = await profileApi.uploadResume(file);
      if (r.warning) toast.error(r.warning);
      else toast.success('Resume uploaded and text extracted');
      onResumesChange(await profileApi.listResumes());
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUploading(false);
    }
  }

  async function extract(id) {
    setExtractingId(id);
    try {
      setProposal(await profileApi.extractResume(id));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setExtractingId(null);
    }
  }

  async function remove(id) {
    if (!confirm('Delete this resume file?')) return;
    try {
      await profileApi.deleteResume(id);
      onResumesChange(resumes.filter((r) => r.id !== id));
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function activate(id) {
    await profileApi.activateResume(id);
    onResumesChange(await profileApi.listResumes());
  }

  async function showText(id) {
    try {
      setPreview(await profileApi.getResume(id));
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Resume"
        description={`PDF, DOCX or TXT up to ${RESUME_MAX_LABEL}. Text is extracted locally.`}
        action={
          <>
            <input ref={inputRef} type="file" accept=".pdf,.docx,.txt" className="hidden" onChange={upload} />
            <Button size="sm" icon={Upload} loading={uploading} onClick={() => inputRef.current?.click()}>
              Upload
            </Button>
          </>
        }
      />
      {!aiConsent && resumes.length > 0 && (
        <div className="border-b border-zinc-200 bg-amber-50 px-5 py-2.5 text-xs text-amber-800 dark:border-zinc-800 dark:bg-amber-500/10 dark:text-amber-300">
          AI extraction is off. To use it, allow sending profile data to the AI provider in <Link to="/settings" className="underline">Settings</Link>. You can
          always fill in your profile manually.
        </div>
      )}
      {resumes.length === 0 ? (
        <EmptyState icon={FileText} title="No resume uploaded" description="Upload your resume to extract text and pre-fill your profile." />
      ) : (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {resumes.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <FileText className="size-5 shrink-0 text-zinc-400" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate">{r.original_name}</span>
                    {r.is_active ? <Badge tone="green">Active</Badge> : null}
                  </div>
                  <div className="text-xs text-zinc-500">
                    {formatDate(r.created_at)} · {(r.size_bytes / 1024).toFixed(0)} KB · {r.text_length ?? 0} chars extracted
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="ghost" icon={Eye} onClick={() => showText(r.id)}>
                  Text
                </Button>
                <a href={profileApi.resumeFileUrl(r.id)}>
                  <Button size="sm" variant="ghost" icon={Download} aria-label="Download" />
                </a>
                {!r.is_active && (
                  <Button size="sm" variant="ghost" onClick={() => activate(r.id)}>
                    Set active
                  </Button>
                )}
                <Button size="sm" variant="secondary" icon={Sparkles} disabled={!aiConsent} loading={extractingId === r.id} onClick={() => extract(r.id)}>
                  Extract to profile
                </Button>
                <Button size="sm" variant="ghost" icon={Trash2} onClick={() => remove(r.id)} aria-label="Delete" />
              </div>
            </li>
          ))}
        </ul>
      )}
      <ExtractReviewModal proposal={proposal} onClose={() => setProposal(null)} onImported={onProfileImported} />
      <Modal open={!!preview} onClose={() => setPreview(null)} title="Extracted text" description={preview?.original_name} size="lg">
        <pre className="max-h-[60vh] overflow-auto text-xs whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">{preview?.extracted_text || '(no text)'}</pre>
      </Modal>
    </Card>
  );
}
