import { StepProgress } from '@/components/ui/StepProgress';
import { BriefIntakeForm } from '@/features/briefs/BriefIntakeForm';

export function NewCampaignPage() {
  return (
    <div className="w-full space-y-6">
      <StepProgress current="Brief" />

      <header className="space-y-1">
        <h1 className="text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-ink">
          Add your brief
        </h1>
        <p className="text-[14px] text-secondary">
          Start with the campaign brief. You can review and edit extracted requirements before
          uploading a video.
        </p>
      </header>

      <BriefIntakeForm />
    </div>
  );
}
