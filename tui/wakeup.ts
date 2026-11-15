import {select ,isCancel} from "@clack/prompts"
import { runGitMode } from "../modes/git";
import chalk from "chalk"
import figlet from "figlet"

import { runCliMode } from "../modes/cli";
const BANNER_FONT = 'ANSI Shadow';
const SHADOW=chalk.hex('#53459a')
const FACE=chalk.hex('#d3baf5').bold

function printBannerWithShadow(ascii:string){
    const bannerlines=ascii.replace(/\s+$/, '').split('\n');
    const maxLen=Math.max(
        ...bannerlines.map((l) => l.length),0);
    const rowWidth=maxLen+2;
    //print shadow
    for (const line of bannerlines){
        console.log(SHADOW((' '+line).padEnd(rowWidth)));
    }
    //move curser backup
        process.stdout.write(`\x1b[${bannerlines.length}A`);
        //print face
        for(const line of bannerlines){
            console.log(FACE(line.padEnd(rowWidth)));
        }

        console.log()
    }


export async function runWakeup(){

let ascii:string;
try{
    ascii=figlet.textSync("DevAgent",{font:BANNER_FONT})
} catch(error){
    ascii=figlet.textSync("DevAgent",{font:"Standard"})
}

printBannerWithShadow(ascii)

// keep showing the main menu until the user picks Exit or presses Ctrl+C
while(true){
    const mode= await select({
        message:"which mode you want to proceed with ?",
        options:[
            {value:"cli",label:"CLI"},
            {value:"git",label:"Git"},
            {value:"exit",label:"Exit"}
        ]
    });

    // if user cancel or picks exit
    if(isCancel(mode)||mode==="exit"){
       console.log(chalk.dim('\n Goodbye.\n'));
       return;
    }

    //now options fucntionality
    if(mode==="cli"){
        await runCliMode();
    }
    else if(mode==="git"){
        await runGitMode();
    }
}

}