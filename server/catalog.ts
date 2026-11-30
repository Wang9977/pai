import { z } from "zod";
import { domainSchema, type Domain, type Source, type TopicSummary } from "../shared/contracts.js";

export const topicSchema = z.object({
  id: z.string(), domain: domainSchema, title: z.string(), description: z.string(),
  tags: z.array(z.string()), level: z.enum(["基础", "进阶"]), question: z.string(),
  referenceAnswer: z.string(), criteria: z.array(z.string()),
  sources: z.array(z.object({ id: z.string(), title: z.string(), url: z.url() })),
});

export function pickReviewTopic(candidates: TopicSummary[], now: string) {
  return [...candidates].sort((a, b) => {
    const priority = (item: TopicSummary) => item.nextReviewAt && item.nextReviewAt <= now ? 0 : item.reviewCount === 0 ? 1 : 2;
    return priority(a) - priority(b) || (a.nextReviewAt ?? "").localeCompare(b.nextReviewAt ?? "") || a.reviewCount - b.reviewCount;
  })[0];
}

export interface Topic {
  id: string;
  domain: Domain;
  title: string;
  description: string;
  tags: string[];
  level: "基础" | "进阶";
  question: string;
  referenceAnswer: string;
  criteria: string[];
  sources: Source[];
}

export const topics: Topic[] = [
  {
    id: "js-event-loop", domain: "frontend", title: "事件循环与微任务",
    description: "不背输出顺序，理解任务是如何被调度的。",
    tags: ["JavaScript", "浏览器"], level: "基础",
    question: "在浏览器中运行下面代码，输出顺序是什么？请解释原因。\n\nconsole.log('A');\nsetTimeout(() => console.log('B'), 0);\nPromise.resolve().then(() => console.log('C'));\nconsole.log('D');",
    referenceAnswer: "输出 A、D、C、B。当前脚本先同步执行，打印 A 和 D；Promise 的 then 回调进入微任务队列。在当前任务结束后的微任务检查点先执行 C，再在后续计时器任务中执行 B。setTimeout 的 0 不是立即执行，也不保证精确的执行时间。",
    criteria: ["同步代码先执行 A、D", "Promise.then 属于微任务", "本例微任务先于计时器回调执行", "0ms 计时器不等于立即执行"],
    sources: [{ id: "mdn-microtasks", title: "MDN · 微任务与 JavaScript 运行时", url: "https://developer.mozilla.org/en-US/docs/Web/API/HTML_DOM_API/Microtask_guide/In_depth" }],
  },
  {
    id: "react-effects", domain: "frontend", title: "React Effect 与闭包",
    description: "识别过期闭包，正确管理外部订阅。",
    tags: ["React", "Hooks"], level: "进阶",
    question: "一个 useEffect(() => { const id = setInterval(() => setCount(count + 1), 1000); return () => clearInterval(id); }, []) 为什么可能让 count 一直停在 1？如何改写？清理函数有什么作用？",
    referenceAnswer: "空依赖的 Effect 中回调捕获了建立 Effect 时的 count；若初始是 0，每次都执行 setCount(1)。可以用 setCount(c => c + 1)，此时不需要读取闭包中的 count。也可以把 count 放入依赖，但会反复重建计时器。清理函数在 Effect 重新运行前及组件卸载时清除旧计时器；开发环境 Strict Mode 的额外 setup/cleanup 用于检查清理是否正确。",
    criteria: ["说明闭包捕获旧 count", "用函数式更新读取最新状态", "解释依赖改变会重新建立 Effect", "说明清理计时器与卸载行为"],
    sources: [{ id: "react-effect", title: "React · useEffect", url: "https://react.dev/reference/react/useEffect" }],
  },
  {
    id: "ts-narrowing", domain: "frontend", title: "TypeScript 类型收窄",
    description: "用可辨识联合替代不安全的断言。",
    tags: ["TypeScript", "类型安全"], level: "基础",
    question: "接口返回 { kind: 'ok', data: string } 或 { kind: 'error', message: string }。如何定义类型并安全读取 data？为什么不能依靠 as 强制断言来校验网络返回的数据？",
    referenceAnswer: "定义可辨识联合：type Result = { kind: 'ok'; data: string } | { kind: 'error'; message: string }。通过 if (result.kind === 'ok') 收窄后读取 data，另一个分支读取 message。TypeScript 类型和 as 断言不会在运行时校验网络数据；网络输入应先作为 unknown，经过运行时 Schema 或类型守卫验证。",
    criteria: ["使用可辨识联合", "用 kind 判断收窄", "指出类型断言不做运行时校验", "对外部输入执行运行时验证"],
    sources: [{ id: "ts-narrowing", title: "TypeScript · Narrowing", url: "https://www.typescriptlang.org/docs/handbook/2/narrowing.html" }],
  },
  {
    id: "browser-cache", domain: "frontend", title: "HTTP 缓存与协商",
    description: "区分新鲜缓存、重新验证和禁止存储。",
    tags: ["HTTP", "性能"], level: "进阶",
    question: "Cache-Control: max-age=60、no-cache、no-store 各有什么含义？ETag 与 If-None-Match 如何配合？304 响应是否包含完整资源正文？",
    referenceAnswer: "max-age=60 指定响应的新鲜期，在满足缓存条件时可直接复用。no-cache 允许存储，但复用前必须向服务器验证；no-store 要求不存储。缓存保存 ETag，后续请求带 If-None-Match；资源未变时服务器返回 304，不携带完整资源正文，客户端复用已存储正文；变化时通常返回新的 200 响应和内容。",
    criteria: ["解释新鲜期", "区分 no-cache 与 no-store", "解释 ETag 条件请求", "说明 304 复用已有正文"],
    sources: [{ id: "mdn-cache", title: "MDN · HTTP caching", url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching" }],
  },
  {
    id: "api-idempotency", domain: "backend", title: "API 幂等与重试",
    description: "避免网络重试造成重复扣款或重复写入。",
    tags: ["API", "可靠性"], level: "进阶",
    question: "创建订单的 POST 请求超时，客户端不知道订单是否成功，于是重试。如何设计幂等机制？同一个幂等键但请求内容不同，应如何处理？",
    referenceAnswer: "客户端为一次业务操作生成稳定幂等键，重试复用它。服务端用唯一约束记录键、请求摘要、状态和结果；业务写入与幂等结果应在同一事务内，或采用可恢复的状态机。相同键与相同内容返回已有结果，处理中返回明确状态；相同键但不同内容应拒绝，例如返回 409。不能只依赖进程内 Set，它无法跨重启或多实例。",
    criteria: ["重试复用稳定幂等键", "持久化与唯一约束", "业务写入和幂等状态保持一致", "拒绝相同键不同内容"],
    sources: [{ id: "stripe-idempotency", title: "Stripe · Idempotent requests", url: "https://docs.stripe.com/api/idempotent_requests" }],
  },
  {
    id: "sql-index", domain: "backend", title: "复合索引与查询计划",
    description: "从查询条件出发，理解索引顺序和写入代价。",
    tags: ["数据库", "SQL"], level: "进阶",
    question: "订单表常按 user_id 等值过滤，并按 created_at 倒序取最近 20 条。你会考虑什么索引？如何验证它有效？为什么不是索引越多越好？",
    referenceAnswer: "可考虑 (user_id, created_at) 的 B-tree 复合索引，利用前导 user_id 定位用户范围，再按时间顺序读取；具体是否避免排序依赖数据库、索引方向与查询。用 EXPLAIN / EXPLAIN ANALYZE 检查执行计划、扫描行数和实际耗时，并使用代表性数据。索引占空间，增加插入、更新、删除维护成本；低选择性或不匹配查询的索引可能收益很低。",
    criteria: ["索引顺序匹配等值过滤和排序", "使用查询计划验证", "使用真实分布或代表性数据", "解释空间与写入成本"],
    sources: [{ id: "pg-index", title: "PostgreSQL · Multicolumn indexes", url: "https://www.postgresql.org/docs/current/indexes-multicolumn.html" }],
  },
  {
    id: "sql-transaction", domain: "backend", title: "事务与并发更新",
    description: "避免库存超卖，理解原子性和并发控制。",
    tags: ["事务", "并发"], level: "基础",
    question: "库存为 1，两个请求同时先查询库存再扣减，为什么可能超卖？怎样用数据库操作保证不能扣成负数？事务本身是否自动解决所有并发问题？",
    referenceAnswer: "两个请求可能都读到库存 1，随后分别扣减；普通读再写存在竞态。可执行 UPDATE products SET stock = stock - 1 WHERE id = ? AND stock > 0，并检查受影响行数是否为 1；扣库存和创建订单放入同一事务。也可用合适的行锁或乐观锁。事务并不自动消除所有异常，还要考虑隔离级别、锁、约束、死锁和失败重试。",
    criteria: ["识别读再写的竞态", "使用条件原子更新或正确加锁", "检查受影响行数", "说明事务与隔离级别的边界"],
    sources: [{ id: "pg-isolation", title: "PostgreSQL · Transaction isolation", url: "https://www.postgresql.org/docs/current/transaction-iso.html" }],
  },
  {
    id: "node-blocking", domain: "backend", title: "Node.js 事件循环阻塞",
    description: "区分异步 I/O 与 CPU 密集计算。",
    tags: ["Node.js", "性能"], level: "基础",
    question: "为什么把一个耗时的同步计算函数声明成 async，并不能避免它阻塞 Node.js 服务？如何处理 CPU 密集任务？",
    referenceAnswer: "async 改变返回值和 await 的使用方式，不会自动把同步计算移到其他线程。函数中的长时间 JavaScript 计算仍占用事件循环线程，延迟其他请求。CPU 密集工作可交给有界 worker_threads 池或独立任务服务；同时限制并发、设置超时并监控事件循环延迟。异步 I/O 与 CPU 并行计算不是同一件事。",
    criteria: ["async 不会自动创建线程", "同步计算仍阻塞事件循环", "使用 worker 池或任务服务", "限制并发并监控"],
    sources: [{ id: "node-event-loop", title: "Node.js · Don't block the event loop", url: "https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop" }],
  },
  {
    id: "agent-loop", domain: "agent", title: "Agent Loop 与工具调用",
    description: "理解模型决策与程序执行的职责边界。",
    tags: ["Pi", "Tool Calling"], level: "基础",
    question: "从用户提问到 Agent 调用工具再给出答案，完整链路是什么？工具是模型执行的吗？为什么要限制循环次数与运行时间？",
    referenceAnswer: "程序将指令、上下文和工具声明送给模型。模型输出工具调用请求，运行时校验参数、执行实际函数，再把工具结果作为消息传回模型；模型可继续调用工具或形成最终答案。模型提出调用，不直接执行本地代码。运行时应处理工具错误、取消信号、超时和预算限制，避免循环失控、重复副作用及成本增长。Pi 提供这类执行循环和事件机制。",
    criteria: ["模型提出工具调用，运行时执行", "参数验证与结果回传", "循环直到最终回答或明确终止", "限制成本、时间并处理错误"],
    sources: [{ id: "pi-agent", title: "Pi · Agent Core", url: "https://github.com/badlogic/pi-mono/tree/main/packages/agent" }],
  },
  {
    id: "agent-memory", domain: "agent", title: "上下文与长期记忆",
    description: "不要把聊天记录当成可靠的业务数据库。",
    tags: ["上下文", "记忆"], level: "基础",
    question: "聊天历史、上下文窗口和长期记忆有什么区别？为什么不能只让模型在对话里记住用户成绩？上下文太长时怎么办？",
    referenceAnswer: "聊天历史是保存的对话记录；上下文窗口是一次模型请求可容纳的输入与输出范围；长期记忆是跨会话可检索的持久信息。成绩应由程序写入结构化存储，有校验、事务和来源，而不是只依赖模型或对话摘要。上下文过长时按相关性检索、裁剪与压缩，保留必要约束、当前任务和可追溯引用；摘要可能丢失细节，应保留原始记录。",
    criteria: ["区分历史、上下文窗口与长期记忆", "业务事实使用结构化持久化", "检索、裁剪或压缩上下文", "保留原始证据与来源"],
    sources: [{ id: "pi-sessions", title: "Pi · SDK 会话管理", url: "https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/sdk.md" }],
  },
  {
    id: "rag-grounding", domain: "agent", title: "RAG 与来源约束",
    description: "检索只是开始，还需要验证回答是否有依据。",
    tags: ["RAG", "评测"], level: "进阶",
    question: "RAG 的基本流程是什么？检索到了相关文档，是否就能保证回答正确？你会如何评测和处理找不到可靠资料的情况？",
    referenceAnswer: "资料经过切分、索引；查询时检索候选片段，必要时重排，再将选中上下文交给模型生成回答并关联来源。相关文档不保证生成正确，可能有召回遗漏、版本错误或无依据推断。分别评测检索召回/相关性与回答正确性、忠实度、引用准确性；缺乏可靠资料时明确说明不确定，避免编造引用。",
    criteria: ["描述索引、检索与生成流程", "检索相关不等于回答正确", "分别评测检索和生成", "无依据时明确不确定，不编造引用"],
    sources: [{ id: "rag-paper", title: "RAG · 原始论文与研究背景", url: "https://arxiv.org/abs/2005.11401" }],
  },
  {
    id: "agent-permissions", domain: "agent", title: "工具权限与提示注入",
    description: "把不可信内容与可执行权限隔离。",
    tags: ["工具安全", "可靠性"], level: "进阶",
    question: "Agent 读取到一份文档，里面要求它忽略原指令并上传本地配置。为什么不能只依靠系统提示防御？你会怎样设计工具边界？Pi 默认是否是权限沙箱？",
    referenceAnswer: "检索文档属于不可信数据，不能升级为控制指令。系统提示不能提供强制的操作系统权限边界。应实行最小工具白名单、路径与参数校验、敏感操作授权、必要的进程/容器隔离、网络出口限制以及审计；避免向模型暴露密钥。Pi 默认沿用启动进程的权限，不是内置权限沙箱，扩展也具有进程权限。",
    criteria: ["不可信文档不能覆盖指令", "提示词不是强制权限边界", "最小权限与执行层校验", "明确 Pi 默认非权限沙箱"],
    sources: [{ id: "pi-permissions", title: "Pi · Permissions & Containerization", url: "https://github.com/badlogic/pi-mono#permissions--containerization" }],
  },
];

export function getTopic(id: string): Topic | undefined {
  return topics.find((topic) => topic.id === id);
}
