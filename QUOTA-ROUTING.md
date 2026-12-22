# QUOTA-ROUTING — 額度路由（NEXT20 B3，2026-12-22）

規則化文件，不做自動化系統。派工前查表；額度耗盡/429 自動換席不硬等；只用免費（ADR-0002）。
數字來源：MEMORY.md 2026-12-22 實測紀錄；額度會變，派工失敗時以實際回應為準並回報 PM 更新本表。

## 軍師尖峰/離峰（阿里百鍊 Token Plan 國際站，計費以中國國定假日為準）
| 時段 | 模型 | 備註 |
|---|---|---|
| 離峰：週末/中國國定假日全天、平日非 09:00–12:00 與 14:00–18:00 | deepseek-v4.1-flash-1214 | 5 折；與 QQ/AMD 同 dps 家族禁互審 |
| 尖峰：平日 09:00–12:00、14:00–18:00 | qwen4-35b-a3b | 可審 QQ/AMD |

## 各團額度
| 團/服務 | 額度 | 備註 |
|---|---|---|
| 🐧QQ團 WorkBuddy | credit=0 free 至 2026-12-31 | 到期備案待 Jesus 定案 |
| ChatAnywhere | 100 次/天、50,000 點/7天 | 軍師備援，省著用 |
| R軍團 Requesty | 200 次/天、20 次/分鐘 | Ultra 429/404 不可用；max_tokens 4096 |
| G團 Gemini | 3.8 Flash 20 次/天（常 503）；3.5 Flash Lite 500 次/天 | 軍師級 |
| Cohere | 1,000 次/月 trial，禁商業 | code 曾有語法錯，僅備援 |
| C團 Cloudflare | 10,000 neurons/天 | gpt-oss-120b 最省（19 neurons/題實測） |
| Vercel AI Gateway | $5/月（Jesus 已綁卡啟用，買額度停月贈） | 省用；free 模型已下架者不派 |
| 阿里（非軍師路徑） | 只 qwen3.8-max/qwen4-max | 其餘不派 |
| ModelScope 魔方 | 省用（401 待綁阿里雲實名未定案） | 不當主力 |
| 騰訊 TokenHub | 免費 tokens 已領但服務未開通（402） | 未儲值，不派 |
| Z團 Z.AI | glm flash 系列永久免費 | 慢（32–60s），深審/非急件 |
| OP/Kilo/AMD/NVIDIA | free 清單輪替 | 每日 08:00 全量測速更新儀表板 |

## 429/空回代打序
1. OP 路由器/lightning（OP 席位內先換）
2. R軍團 Lightning
3. C團 gpt-oss-120b
代打仍須守 TEAM-MATRIX 禁互審（代打者家族不得與施工者相同）；代打記錄作者模型與秒數。
連續兩次失敗停下來回報 PM，不連產同樣請求耗額度。
