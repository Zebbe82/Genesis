"use client";

import { useId, useState, type ReactNode } from "react";
import { Tooltip } from "@base-ui/react/tooltip";
import { Info } from "lucide-react";

const explanations = {
  "Prompt creativity": "Higher levels explore more unusual ideas within your theme. Paradox is the most playful.",
  "Max kept per job": "How many of the four images from each Midjourney job Genesis can keep.",
  "Resume batch": "Continues toward your keep target. Genesis may generate more images.",
  "Check unjudged images": "Checks only saved images that still need a verdict. Each new check may use OpenRouter credits.",
};

export type HelpTopic = keyof typeof explanations;

type MenuHelpProps = { topic: HelpTopic } | { topic: "AI upscale"; explanation: string };

export function MenuHelp(props: MenuHelpProps) {
  const { topic } = props;
  const triggerId = useId();
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Root open={open} onOpenChange={setOpen} triggerId={triggerId}>
      <Tooltip.Trigger id={triggerId} type="button" aria-label={`About ${topic.toLowerCase()}`} aria-describedby={open ? descriptionId : undefined}
        delay={200} closeDelay={100} closeOnClick={false} onClick={() => setOpen(true)}
        className="inline-flex size-6 shrink-0 cursor-help items-center justify-center rounded-full text-primary hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary">
        <Info aria-hidden="true" size={16} strokeWidth={1.75} />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner side={topic === "Prompt creativity" ? "right" : "top"} sideOffset={6} collisionPadding={10} className="z-50">
          <Tooltip.Popup id={descriptionId} role="tooltip" className="max-w-[min(17rem,calc(100vw-24px))] rounded-lg border border-primary/55 bg-popover px-3 py-2 text-sm leading-snug text-popover-foreground shadow-lg">
            {props.topic === "AI upscale" ? props.explanation : explanations[props.topic]}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function ExplainedAction({ topic, children }: { topic: "Resume batch" | "Check unjudged images"; children: ReactNode }) {
  return <div className="inline-flex flex-col items-start gap-1">
    <div className="inline-flex items-center gap-1">{children}<MenuHelp topic={topic} /></div>
    <span className="text-xs text-muted-foreground">{topic === "Resume batch" ? "Continues toward your keep target." : "Checks saved images only."}</span>
  </div>;
}
