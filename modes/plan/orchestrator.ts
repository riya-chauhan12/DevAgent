import { confirm,isCancel,text } from "@clack/prompts";
import chalk from "chalk";
import { ToolLoopAgent } from "ai";
import { getAgentModel } from "../../ai/ai.config";
import { ActionTracker } from "../agent/actionTracker";
import { defaultAgentConfig } from "../agent/types";
import { runApprovalFlow } from "../agent/approval";
import { renderTerminalMarkdown } from "../../tui/terminal";
import { stepCountIs} from "ai";
import { ToolExecutor } from "../agent/ToolExecutor";
import { generatePlan } from "./planner";
import { selectSteps } from "./selection";
import { printPlan } from "./selection";
import { createAgentTools } from "../agent/agentTool";
import type { PlanStep } from "./types";
import { createWebTools } from "./web-tools";
import { offerCommitAfterChanges } from "../git";


function stepPrompt(goal: string, step: PlanStep, all: PlanStep[]): string {
    return [
        `Overall goal: ${goal}`,
        `Full plan: ${all.map((s, i) => `${i + 1}. ${s.title}`).join(" | ")}`,
        `Current step: ${step.title}`,
        step.description,
        step.hints?.length ? `Hints:\n- ${step.hints.join("\n- ")}` : "",
    ].filter(Boolean).join("\n");
}
export async function runPlanMode():Promise<void>{
    console.log(chalk.bold('\n ⏱️ Plan Mode \n'));
    const goal=await text({message:"What is your goal?"})
    if(isCancel(goal) ||!goal.trim()) return;
    
    const plan=await generatePlan(goal);
    
    printPlan(plan);
    const selected=await selectSteps(plan)
    if(selected.length===0) return ;
    const procceed =await confirm({
        message :`Execute ${selected.length} step(s)?`,
        initialValue:true
    });
    if(isCancel(procceed)|| !procceed) return;

    const config=defaultAgentConfig();
     const tracker=new ActionTracker();
      const executor=new ToolExecutor(tracker, config)

    const tools={
    ...createAgentTools(executor),
    ...createWebTools(tracker)
    }

for (const [i, step] of selected.entries()) {
    console.log(chalk.bold(`\n 🛠️ Step ${i + 1}/${selected.length}: ${step.title}\n`));
    const agent = new ToolLoopAgent({
        model: getAgentModel(),
        stopWhen: stepCountIs(20),
        instructions: [
            `Workspace root: ${config.codebasePath}`,
            "All file changes are staged until the user approves them.",
            "Do ONLY the current step. Changes staged by earlier steps are visible via read_file.",
            "When done, reply with a short summary of what you staged.",
        ].join("\n"),
        tools,
    });
    try {
        const r = await agent.generate({ prompt: stepPrompt(plan.goal, step, plan.steps) });
        if (r.text?.trim()) console.log(renderTerminalMarkdown(r.text));
    } catch (e) {
        console.log(chalk.red(`\nStep failed: ${(e as Error).message}\n`));
        const cont = await confirm({ message: "Continue with the next step?", initialValue: false });
        if (isCancel(cont) || !cont) break;
    }
}
const ok =await runApprovalFlow(tracker);
if (!ok) {
    console.log(chalk.yellow("\nNo changes applied.\n"));
    return executor.clearStaging();
}
const { errors }= executor.applyApprovedFromTracker();
if(errors.length){
    console.log(chalk.red('\nSome operations reported errors:\n'));
    for(const e of errors) console.log(chalk.red(` -${e}`));
}else{
 console.log(chalk.green('\n✔️ Applied\n'));
    }
executor.clearStaging();
await offerCommitAfterChanges();

}