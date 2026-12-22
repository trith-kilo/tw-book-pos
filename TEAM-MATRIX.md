# TEAM-MATRIX — 分工矩陣（NEXT20 B2，2026-12-22）

流程（Jesus 2026-12-20 晚定案蜂巢式）：三多利 PM 想問題 → 軍師孔明 plan/先審 →
五團工程與交叉審 → PM 修 P0 → 軍師複審＋dpsV4.1 F 驗 → PM 總審收。
**禁同模型自審**：施工與審查/驗收不得同一模型家族（下表），PM 總審核對。

## 團與模型家族
| 團 | 主力模型 | 備援 | 家族標籤 |
|---|---|---|---|
| 三多利 PM | Muse（本體） | — | PM |
| 軍師孔明 | 百鍊：離峰 deepseek-v4.1-flash-1214（5折）/尖峰 qwen4-35b-a3b | — | dps（離峰時）/qwen（尖峰時） |
| 🦸AMD 超人團 | DeepSeek-V4-Flash | Qwen3.8-Flash-Next | dps |
| 👹NVIDIA 惡魔團 | nemotron-3-nano-omni-30b-a3b-reasoning | Qwen4（派工加大 max_tokens） | nano |
| 🦍Kilo | nemotron-3.5-super-vl:free | lightning:free | super-vl |
| 🦁OP獅團 | nemotron-3.5-super-vl:free | glm-latest:free、ultra、lightning（ADR-0006） | super-vl |
| 🐧QQ團 | deepseek-v4.1-flash（dpsV4.1 F，free 至 2026-12-31） | hy4flash-free | dps |
| R軍團 | Nano Omni | Lightning、Gemma 4（max_tokens 4096） | nano |
| C團 | llama-3.3-70b / gpt-oss-120b / glm-4.7-flash / qwen3.8-27b | 互備 | cloudflare |
| Z團 | glm-4.7-flash（慢，深審用） | glm-4.5-flash | glm |
| G團 | Gemini 3.5 Flash Lite（軍師級） | 3.8 Flash（20/天，常 503） | gemini |
| ChatAnywhere | GPT-5.x / dps-v4.1-flash（軍師備援省用） | — | gpt/dps |

## 禁互審對（同家族）
- **OP ↔ Kilo**：同 super-vl，不互審。
- **R軍團 ↔ NVIDIA**：同 nano-omni，不互審。
- **QQ ↔ 百鍊軍師（離峰 dps）↔ AMD（DeepSeek）**：同 dps 家族，不互審；
  軍師尖峰 qwen4 時與 QQ/AMD 可互審（家族不同），報告須註明當時模型。
- 同團內換備援模型仍同家族標籤者，視同自審、禁止。

## 席位規則
- 每階必填：施工團＋作者模型、審查團＋審查模型、驗收團＋模型、秒數/額度；**缺欄退回**（B2 Gate）。
- 空回/逾時誠實標未完成，席位由代打序補（QUOTA-ROUTING.md），不假裝。
- R2 模組（MODULE-REGISTRY）：軍師先審＋Jesus 核准才施工，預設 dry-run。
- 測速最快不自動換主力；D 級（回空/邏輯錯）淘汰不拉回；主力變更由 Jesus 定案。
- QQ free 2026-12-31 到期：備案 ~/workspace/proactivity/qq-free-expiry-backup-2026-12-21.md
  （交叉審改 AMD↔NVIDIA、Kilo 第三席），Jesus 未定案前不自行切換。
