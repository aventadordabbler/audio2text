import { useEffect, useState, type FormEvent } from "react"
import { ArrowRight, AudioLines, ChevronDown, LoaderCircle, Mic, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { api, errorMessage, importWav, STT_LANGUAGE_OPTIONS, type Meeting, type MinutesFormat, type Voiceprint } from "@/lib/meetings"

export function CreateMeetingDialog({
  open,
  onOpenChange,
  onCreated,
  minutesFormats,
  voiceprints,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (meeting: Meeting) => void
  minutesFormats: MinutesFormat[]
  voiceprints: Voiceprint[]
}) {
  const [title, setTitle] = useState("")
  const [source, setSource] = useState("recording")
  const [files, setFiles] = useState<File[]>([])
  const [language, setLanguage] = useState("auto")
  const [meetingLevel, setMeetingLevel] = useState("公开")
  const [echoCancellationEnabled, setEchoCancellationEnabled] = useState(false)
  const [echoDelayMs, setEchoDelayMs] = useState("")
  const [minutesFormatId, setMinutesFormatId] = useState("default")
  const [keySpeakerIds, setKeySpeakerIds] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ completed: number; total: number } | null>(null)
  const [error, setError] = useState("")
  useEffect(() => {
    if (open) {
      setTitle("")
      setSource("recording")
      setFiles([])
      setLanguage("auto")
      setMeetingLevel("公开")
      setEchoCancellationEnabled(false)
      setEchoDelayMs("")
      setMinutesFormatId(minutesFormats.find((item) => item.is_default)?.id || minutesFormats[0]?.id || "default")
      setKeySpeakerIds([])
      setUploadProgress(null)
      setError("")
    }
  }, [open])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!title.trim()) {
      setError("请为这场会议起个名字。")
      return
    }
    if (source === "wav" && !files.length) return
    const parsedEchoDelayMs = Number.parseInt(echoDelayMs, 10)
    if (echoCancellationEnabled && (!Number.isInteger(parsedEchoDelayMs) || parsedEchoDelayMs < 1 || parsedEchoDelayMs > 2000)) {
      setError("回声传播延时须为 1–2000 毫秒。")
      return
    }
    setSubmitting(true)
    setError("")
    try {
      const result = source === "wav"
        ? await importWav(files, title.trim(), language, minutesFormatId, (completed, total) => setUploadProgress({ completed, total }), keySpeakerIds, meetingLevel, echoCancellationEnabled, parsedEchoDelayMs)
        : await api<Meeting>("/api/meetings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          language: language === "auto" ? null : language,
          meeting_level: meetingLevel,
          minutes_format_id: minutesFormatId,
          key_speaker_ids: keySpeakerIds,
          echo_cancellation_enabled: echoCancellationEnabled,
          echo_delay_ms: echoCancellationEnabled ? parsedEchoDelayMs : null,
        }),
      })
      const meeting = "meeting" in result ? result.meeting : result
      onCreated(meeting)
      onOpenChange(false)
      if ("upload" in result) void result.upload.catch(() => {})
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setSubmitting(false)
      setUploadProgress(null)
    }
  }

  const selectedKeySpeakers = voiceprints.filter((voiceprint) => keySpeakerIds.includes(voiceprint.id))
  const keySpeakerLabel = selectedKeySpeakers.length === 0
    ? "选择重点人员"
    : selectedKeySpeakers.length === 1
      ? selectedKeySpeakers[0].name
      : `已选择 ${selectedKeySpeakers.length} 人`

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!submitting) onOpenChange(value)
      }}
    >
      <DialogContent
        id="create-dialog"
        className="create-dialog max-h-[90vh] gap-0 overflow-y-auto p-0 sm:max-w-[460px]"
      >
        <form id="create-form" onSubmit={submit}>
          <div className="create-dialog-body px-7 pb-7 pt-8">
            <div className="mb-5 flex items-start gap-3">
              <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-neutral-100 bg-neutral-50 text-neutral-600">
                <AudioLines className="size-6" />
              </div>
              <DialogHeader className="pt-1 text-left">
                <DialogTitle className="text-xl font-semibold tracking-tight">
                  开始一场新会议
                </DialogTitle>
                <DialogDescription className="mt-2 leading-6">
                  设置会议名称与转写语言。
                </DialogDescription>
              </DialogHeader>
            </div>
            <div className="mt-7 space-y-5">
              <div className="space-y-2.5">
                <Label htmlFor="source-input">创建方式</Label>
                <Select value={source} onValueChange={setSource} disabled={submitting}>
                  <SelectTrigger id="source-input" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent
                    position="popper"
                    side="bottom"
                    align="start"
                    sideOffset={4}
                    avoidCollisions={false}
                    className="meeting-filter-menu"
                  >
                    <SelectItem value="recording">实时录音</SelectItem>
                    <SelectItem value="wav">导入音频（WAV/MP3）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2.5">
                <Label htmlFor="meeting-level-input">会议等级</Label>
                <Select value={meetingLevel} onValueChange={setMeetingLevel} disabled={submitting}>
                  <SelectTrigger id="meeting-level-input" className="h-11 w-full"><SelectValue /></SelectTrigger>
                  <SelectContent position="popper" side="bottom" align="start" sideOffset={4} avoidCollisions={false} className="meeting-filter-menu">
                    <SelectItem value="公开">公开</SelectItem>
                    <SelectItem value="内部">内部</SelectItem>
                    <SelectItem value="涉密">涉密</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2.5">
                <Label htmlFor="minutes-format-input">纪要格式</Label>
                <Select value={minutesFormatId} onValueChange={setMinutesFormatId} disabled={submitting}>
                  <SelectTrigger id="minutes-format-input" className="h-11 w-full"><SelectValue placeholder="选择纪要格式" /></SelectTrigger>
                  <SelectContent position="popper" side="bottom" align="start" sideOffset={4} avoidCollisions={false} className="meeting-filter-menu">
                    {minutesFormats.map((format) => <SelectItem key={format.id} value={format.id}>{format.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <details className="rounded-lg border border-border/70 bg-muted/30 p-3.5">
                <summary className="cursor-pointer text-sm font-medium">高级选项</summary>
                <div className="mt-4 space-y-5">
                  <div className="space-y-3">
                    <label className="flex items-center justify-between gap-4">
                      <span>
                        <strong className="block text-sm font-medium">启用回声消除</strong>
                        <small className="mt-1 block text-xs leading-5 text-muted-foreground">离线导入使用 WPE，实时录音请求浏览器回声消除。</small>
                      </span>
                      <Switch checked={echoCancellationEnabled} onCheckedChange={setEchoCancellationEnabled} disabled={submitting} aria-label="启用回声消除" />
                    </label>
                    {echoCancellationEnabled && <div className="space-y-2">
                      <Label htmlFor="echo-delay-input">回声传播延时（毫秒）</Label>
                      <Input id="echo-delay-input" type="number" min={1} max={2000} step={1} value={echoDelayMs} onChange={(event) => setEchoDelayMs(event.target.value)} disabled={submitting} required className="h-11" />
                      <p className="text-xs leading-5 text-muted-foreground">填写扬声器声音传播到录音麦克风的实际延时，范围为 1–2000 毫秒。</p>
                    </div>}
                  </div>
                  <div className="space-y-2.5">
                    <Label>重点人员（可选）</Label>
                    {voiceprints.length ? <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="outline" disabled={submitting} className="h-11 w-full justify-between font-normal">
                          <span className={selectedKeySpeakers.length ? "text-foreground" : "text-muted-foreground"}>{keySpeakerLabel}</span>
                          <ChevronDown className="size-4 text-muted-foreground" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="meeting-filter-menu w-(--radix-dropdown-menu-trigger-width) min-w-0">
                        {voiceprints.map((voiceprint) => <DropdownMenuCheckboxItem
                          key={voiceprint.id}
                          checked={keySpeakerIds.includes(voiceprint.id)}
                          disabled={submitting}
                          onSelect={(event) => event.preventDefault()}
                          onCheckedChange={(checked) => setKeySpeakerIds((current) => checked ? [...current, voiceprint.id] : current.filter((id) => id !== voiceprint.id))}
                        >
                          <span className="min-w-0 truncate">{voiceprint.name}</span>{voiceprint.department_name && <small className="ml-auto shrink-0 text-muted-foreground">{voiceprint.department_name}</small>}
                        </DropdownMenuCheckboxItem>)}
                      </DropdownMenuContent>
                    </DropdownMenu> : <p className="text-xs leading-5 text-muted-foreground">暂无可选声纹，可直接创建会议。</p>}
                  </div>
                </div>
              </details>
              {source === "wav" && <div className="space-y-2.5">
                <Label htmlFor="wav-input">音频文件</Label>
                <Input id="wav-input" type="file" multiple accept=".wav,.mp3,audio/wav,audio/x-wav,audio/mpeg" required disabled={submitting}
                  onChange={(event) => {
                    const selected = Array.from(event.target.files || [])
                    setFiles(selected)
                    if (selected[0] && !title.trim()) setTitle(selected[0].name.replace(/\.(wav|mp3)$/i, "").slice(0, 80))
                  }} />
              </div>}

              <div className="space-y-2.5">
                <Label htmlFor="title-input">
                  会议名称 <span className="text-muted-foreground">*</span>
                </Label>
                <Input
                  id="title-input"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="例如：产品设计周会"
                  maxLength={80}
                  required
                  disabled={submitting}
                  className="h-11"
                />
              </div>
              <div className="space-y-2.5">
                <Label htmlFor="language-input">转写语言</Label>
                <Select value={language} onValueChange={setLanguage} disabled={submitting}>
                  <SelectTrigger id="language-input" className="h-11 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent
                    position="popper"
                    side="bottom"
                    align="start"
                    sideOffset={4}
                    avoidCollisions={false}
                    className="meeting-filter-menu"
                  >
                    {STT_LANGUAGE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.value === "auto" && <Sparkles className="size-3.5 text-neutral-500" />}
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs leading-5 text-muted-foreground">
                  指定语言可以帮助模型更准确地理解对话。
                </p>
              </div>
            </div>
            {error && (
              <p id="create-error" role="alert" className="mt-4 text-sm text-destructive">
                {error}
              </p>
            )}
            {source !== "wav" && <div className="mt-6 flex items-start gap-2.5 rounded-lg bg-muted/60 px-3.5 py-3 text-xs leading-5 text-muted-foreground">
              <Mic className="mt-0.5 size-3.5 shrink-0" />
              <p>创建后进入会议，点击「开始录音」才会开启麦克风。</p>
            </div>}
          </div>
          <DialogFooter className="m-0 border-t bg-muted/30 px-7 py-5 sm:justify-between">
            <Button
              id="cancel-create"
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              取消
            </Button>
            <Button id="submit-create" type="submit" disabled={submitting || (source === "wav" && !files.length)} className="gap-2 px-5">
              {submitting ? <LoaderCircle className="size-4 animate-spin" /> : null}{source === "wav" ? (submitting ? (uploadProgress ? `正在上传分片 ${uploadProgress.completed}/${uploadProgress.total}` : "正在上传并解析") : "上传并创建") : "创建并进入"}
              <ArrowRight className="size-4" />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
