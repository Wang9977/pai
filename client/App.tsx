import { useEffect, useRef, useState } from "react";
import {
  domainLabels, ratingLabels, type AuthStatus, type Dashboard, type Domain, type Rating, type Review, type TopicSummary,
} from "../shared/contracts.js";
import { api, ApiError } from "./api.js";
import { Login } from "./Login.js";

type Page = "today" | "topics" | "history";
const domains: Domain[] = ["frontend", "backend", "agent"];
const ratings: Rating[] = [0, 1, 2];
const staticMode = import.meta.env.VITE_STATIC_MODE === "true";
const domainMarks: Record<Domain, string> = { frontend: "</>", backend: "{ }", agent: "✧" };

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}
function due(topic: TopicSummary) {
  return topic.nextReviewAt !== null && new Date(topic.nextReviewAt).getTime() <= Date.now();
}

export function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api<AuthStatus>("/auth/session").then((status) => { if (current) setAuth(status); })
      .catch((reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : "登录状态加载失败"); });
    return () => { current = false; };
  }, []);
  function expired() {
    setNotice("登录已过期，请重新登录。你的复习记录和草稿会保留。");
    setAuth({ required: true, authenticated: false, username: null });
  }
  async function logout() {
    await api<void>("/auth/logout", { method: "POST" });
    setNotice("已退出登录");
    setAuth({ required: true, authenticated: false, username: null });
  }
  if (!auth) return <div className="empty-state" role="status">{error
    ? <><div role="alert">{error}</div><button className="button secondary" onClick={() => location.reload()}>重试</button></>
    : "正在确认登录状态…"}</div>;
  if (!auth.authenticated) return <Login notice={notice} onLogin={(status) => { setNotice(null); setAuth(status); }} />;
  return <ReviewWorkspace onSessionExpired={expired} onLogout={auth.required ? logout : undefined} />;
}

function ReviewWorkspace({ onSessionExpired, onLogout }: { onSessionExpired: () => void; onLogout?: () => Promise<void> }) {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [page, setPage] = useState<Page>("today");
  const [domain, setDomain] = useState<Domain | "all">("all");
  const [search, setSearch] = useState("");
  const [historyFilter, setHistoryFilter] = useState<"all" | "weak">("all");
  const [review, setReview] = useState<Review | null>(null);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answerInput = useRef<HTMLTextAreaElement>(null);
  const feedbackPanel = useRef<HTMLDivElement>(null);

  async function reload() {
    const data = await api<Dashboard>("/dashboard");
    setDashboard(data);
    return data;
  }

  useEffect(() => {
    let current = true;
    api<Dashboard>("/dashboard").then((data) => {
      if (current) { setDashboard(data); setReview(data.activeReview); }
    }).catch((reason: unknown) => {
      if (current) {
        if (reason instanceof ApiError && reason.status === 401) onSessionExpired();
        else setError(reason instanceof Error ? reason.message : "加载失败");
      }
    });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!review) return;
    try {
      setAnswer(review.answer ?? localStorage.getItem(`pai:draft:${review.id}`) ?? "");
    } catch (reason) {
      console.error("Draft read failed", reason);
      setError("浏览器无法读取草稿；已保存的复习记录仍在服务端");
      setAnswer(review.answer ?? "");
    }
  }, [review?.id, review?.answer]);

  useEffect(() => {
    if (review?.status === "awaiting_answer") answerInput.current?.focus();
    if (review?.feedback) feedbackPanel.current?.focus();
  }, [review?.id, review?.status]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await action(); } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) onSessionExpired();
      else setError(reason instanceof Error ? reason.message : "操作失败，请重试");
    } finally { setBusy(false); }
  }

  function start(topicId?: string, selectedDomain?: Domain) {
    void run(async () => {
      const next = await api<Review>("/reviews", { method: "POST", body: { topicId, domain: selectedDomain } });
      setReview(next);
      await reload();
    });
  }

  function updateAnswer(text: string) {
    setAnswer(text);
    if (!review) return;
    try { localStorage.setItem(`pai:draft:${review.id}`, text); } catch (reason) {
      console.error("Draft write failed", reason);
      setError("浏览器无法保存草稿，请不要在提交前刷新页面");
    }
  }

  function submit() {
    if (!review) return;
    void run(async () => {
      const key = `pai:request:${review.id}`;
      let requestId = localStorage.getItem(key);
      if (!requestId) {
        requestId = crypto.randomUUID();
        localStorage.setItem(key, requestId);
      }
      const result = await api<Review>(`/reviews/${review.id}/answer`, {
        method: "POST", body: { answer: answer.trim(), requestId },
      });
      setReview(result);
      await reload();
    });
  }

  function rate(rating: Rating) {
    if (!review) return;
    void run(async () => {
      const result = await api<Review>(`/reviews/${review.id}/rating`, { method: "POST", body: { rating } });
      setReview(result);
      localStorage.removeItem(`pai:draft:${review.id}`);
      await reload();
    });
  }

  function discard() {
    if (!review) return;
    void run(async () => {
      await api<void>(`/reviews/${review.id}`, { method: "DELETE" });
      localStorage.removeItem(`pai:draft:${review.id}`);
      localStorage.removeItem(`pai:request:${review.id}`);
      setReview(null);
      await reload();
    });
  }

  function synchronize() {
    void run(async () => {
      const data = await reload();
      if (review) setReview(await api<Review>(`/reviews/${review.id}`));
      else setReview(data.activeReview);
    });
  }

  const filtered = dashboard?.topics.filter((topic) => (domain === "all" || topic.domain === domain)
    && `${topic.title} ${topic.description} ${topic.tags.join(" ")}`.toLowerCase().includes(search.toLowerCase())) ?? [];
  const dueTopics = dashboard?.topics.filter(due) ?? [];
  const progress = dashboard ? Math.round(dashboard.stats.reviewedTopics / dashboard.stats.totalTopics * 100) : 0;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a href={import.meta.env.BASE_URL} className="brand" aria-label="PAI 首页"><span className="brand-mark">p.</span><span>PAI<small>PERSONAL LEARNING AGENT</small></span></a>
        <div className="nav-label">学习工作台</div>
        <nav aria-label="主导航">
          {([
            ["today", "◷", "今日复习"], ["topics", "▦", "知识地图"], ["history", "↺", "复习记录"],
          ] as const).map(([key, icon, label]) => (
            <button key={key} className={`nav-item ${page === key ? "active" : ""}`}
              aria-current={page === key ? "page" : undefined}
              disabled={busy} onClick={() => { setPage(key); setReview(null); }}>
              <span aria-hidden="true">{icon}</span>{label}
              {key === "today" && dueTopics.length > 0 && <b className="nav-count">{dueTopics.length}</b>}
            </button>
          ))}
        </nav>
        <div className="sidebar-note"><span className="spark">✦</span><p>不止记住答案，<br />更要理解为什么。</p><small>每天一点，慢慢变强。</small></div>
        <div className="profile"><span className="avatar">我</span><div>个人学习空间<small><span className="status-dot" />{staticMode ? "静态自评 · 浏览器存储" : "本地优先 · 单人使用"}</small></div></div>
      </aside>

      <main>
        <header className="topbar">
          <div>我的学习空间 <span>/</span> <strong>{page === "today" ? "今日复习" : page === "topics" ? "知识地图" : "复习记录"}</strong></div>
          <div className="topbar-actions"><span className={`mode-badge ${dashboard?.mode === "ai" ? "ai" : ""}`}>
            <span className="status-dot" />{dashboard?.mode === "ai" ? "Pi AI 评价" : "自评模式"}
          </span>{onLogout && <button className="text-button" disabled={busy} onClick={() => { void run(onLogout); }}>退出登录</button>}</div>
        </header>
        <div className="content">
          {error && <div className="error-banner" role="alert"><span>{error}</span><button disabled={busy} onClick={synchronize}>重新同步</button></div>}
          {!dashboard ? <div className="empty-state" role="status">正在打开你的学习空间…</div> : <>
            {review ? (
              <section className="review-workspace">
                <div className="section-heading">
                  <div><div className="eyebrow">ACTIVE RECALL / 主动回忆</div><h1>{review.title}</h1><p>{domainLabels[review.domain]} · {review.mode === "ai" ? "Pi AI 评价" : "对照参考答案自评，不使用 AI 评分"}</p></div>
                  {review.status === "awaiting_answer" && <button className="button secondary" disabled={busy} onClick={discard}>放弃本题</button>}
                  {review.status === "completed" && <button className="button secondary" onClick={() => setReview(null)}>返回工作台</button>}
                </div>
                <div className="review-grid">
                  <div className="card question-card">
                    <div className="card-kicker"><span>01</span> 先独立思考，再验证理解</div>
                    <h2>本轮问题</h2><pre className="question">{review.question}</pre>
                    <label htmlFor="answer">你的回答 <span>用自己的语言，解释思路和原因</span></label>
                    <textarea id="answer" ref={answerInput} value={review.status === "awaiting_answer" ? answer : review.answer ?? ""}
                      onChange={(event) => updateAnswer(event.target.value)} disabled={busy || review.status !== "awaiting_answer"}
                      maxLength={12000} placeholder="先不要查资料。写下你现在的理解，代码或例子也可以…" rows={9} />
                    <div className="answer-footer"><small>{answer.length} / 12000</small>
                      {review.status === "awaiting_answer" && <button className="button primary" disabled={busy || !answer.trim()} onClick={submit}>
                        {busy ? (review.mode === "ai" ? "Pi 正在评价…" : "正在保存…") : review.mode === "ai" ? "提交并获取 AI 反馈 →" : "提交并查看参考答案 →"}
                      </button>}
                    </div>
                    {busy && <p className="loading-note" role="status">正在处理，请勿重复提交。AI 评价最长约 60 秒。</p>}
                  </div>
                  <div className="feedback-column">
                    {review.feedback ? <div ref={feedbackPanel} tabIndex={-1} className="card feedback-card">
                      <div className="card-kicker"><span>02</span> 校准理解</div>
                      <h2>{review.feedback.assessment ? "Pi 的复习反馈" : "参考答案与自评"}</h2>
                      {review.feedback.assessment && <>
                        <div className="score"><b>{review.feedback.assessment.score}</b><span>/ 100 · AI 辅助评价</span></div>
                        <p>{review.feedback.assessment.explanation}</p>
                        {([
                          ["已掌握", review.feedback.assessment.correctPoints],
                          ["待补充", review.feedback.assessment.missingPoints],
                          ["需要纠正", review.feedback.assessment.misconceptions],
                        ] as const).map(([label, points]) => points.length > 0 && <div className="feedback-list" key={label}><h3>{label}</h3><ul>{points.map((point, i) => <li key={i}>{point}</li>)}</ul></div>)}
                      </>}
                      <h3>参考答案</h3><p className="reference">{review.feedback.referenceAnswer}</p>
                      <h3>检查这几个要点</h3><ul className="criteria">{review.feedback.criteria.map((point) => <li key={point}>{point}</li>)}</ul>
                      <h3>继续阅读</h3><div className="sources">{review.feedback.sources.map((source) => <a key={source.id} href={source.url} target="_blank" rel="noreferrer">{source.title} ↗</a>)}</div>
                      {review.status === "awaiting_rating" && <div className="self-rating"><h3>对照之后，你掌握了多少？</h3><p>只有选择自评结果后，才会记录成绩和安排复习。</p>
                        <div className="rating-buttons">{ratings.map((rating) => <button disabled={busy} key={rating} className={`button rating-${rating}`} onClick={() => rate(rating)}>{ratingLabels[rating]}</button>)}</div>
                      </div>}
                      {review.status === "completed" && <div className="completion" role="status"><strong>✓ 已记录 · {review.rating !== null && ratingLabels[review.rating]}</strong><p>下次复习：{review.nextReviewAt && dateLabel(review.nextReviewAt)}</p>
                        <button className="button primary" disabled={busy} onClick={() => start(undefined, review.domain)}>继续同方向复习 →</button>
                      </div>}
                    </div> : <div className="card thinking-card"><div className="thinking-symbol">✧</div><h2>先回忆，后揭晓</h2><p>主动提取知识，比反复阅读更能暴露理解上的空白。</p><div className="step"><b>1</b> 独立回答，不必追求完美</div><div className="step"><b>2</b> 对照反馈，找出理解缺口</div><div className="step"><b>3</b> 记录表现，安排下一次复习</div><small>参考答案只会在提交后显示。</small></div>}
                  </div>
                </div>
              </section>
            ) : <>
              <section className="hero">
                <div><div className="eyebrow">A LITTLE EVERY DAY, A LOT OVER TIME</div><h1>把知识变成<br />真正的<span>掌握。</span></h1><p>前端、后端与 Agent 开发。通过提问、反馈和间隔复习，<br className="desktop-break" />建立属于自己的知识体系。</p>
                  <button className="button primary" disabled={busy} onClick={() => start()}>{dashboard.activeReview ? "继续未完成的复习" : "开始一轮复习"} <span>→</span></button>
                  <small className="hero-caption">{staticMode ? "GitHub Pages 静态版 · 数据仅保存在当前浏览器" : dashboard.mode === "self" ? "无需密钥即可使用 · 当前为自评模式" : `由 Pi 驱动 · ${dashboard.model}`}</small>
                </div>
                <div className="hero-art" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="art-core">✧</div><span className="art-pill pill-one">&lt;/&gt; 前端</span><span className="art-pill pill-two">{'{ }'} 后端</span><span className="art-pill pill-three">✦ Agent</span><span className="art-caption">CONNECT. RECALL. GROW.</span></div>
              </section>
              <section className="stats-grid" aria-label="学习统计">
                <div className="stat card"><span>知识覆盖</span><strong>{dashboard.stats.reviewedTopics}<small> / {dashboard.stats.totalTopics}</small></strong><div className="progress-track"><i style={{ width: `${progress}%` }} /></div></div>
                <div className="stat card"><span>今日待复习 <b className="tiny-dot purple" /></span><strong>{dashboard.stats.dueTopics}<small> 个知识点</small></strong><small>让遗忘发生得慢一点</small></div>
                <div className="stat card"><span>累计复习</span><strong>{dashboard.stats.completedReviews}<small> 次</small></strong><small>{dashboard.stats.correctReviews} 次掌握记录</small></div>
                <div className="stat card"><span>连续学习</span><strong>{dashboard.stats.streak}<small> 天</small></strong><small>每一次回忆都算数</small></div>
              </section>

              {page === "today" && <>
                <div className="section-heading"><div><h2>你的复习路线</h2><p>选择一个方向，从理解到应用。</p></div><span className="subtle">3 个方向 · 12 个知识点</span></div>
                <div className="domain-grid">{domains.map((key) => {
                  const items = dashboard.topics.filter((topic) => topic.domain === key);
                  const count = items.filter((topic) => topic.reviewCount > 0).length;
                  return <button className={`card domain-card ${key}`} key={key} disabled={busy} onClick={() => start(undefined, key)}>
                    <span className="domain-icon">{domainMarks[key]}</span><span className="domain-arrow">↗</span><h3>{domainLabels[key]}</h3>
                    <p>{key === "frontend" ? "语言、浏览器与用户体验" : key === "backend" ? "数据、并发与系统可靠性" : "模型、工具与智能工作流"}</p>
                    <div className="domain-footer"><span>{count} / {items.length} 已复习</span><span>开始复习 →</span></div>
                  </button>;
                })}</div>
                <div className="section-heading"><div><h2>到期复习 <span className="count-chip">{dueTopics.length}</span></h2><p>优先巩固，减少遗忘。</p></div><button className="text-button" onClick={() => setPage("topics")}>查看全部知识点 →</button></div>
                {dueTopics.length ? <div className="topic-list">{dueTopics.map((topic) => <TopicRow key={topic.id} topic={topic} disabled={busy} onStart={() => start(topic.id)} />)}</div>
                  : <div className="card empty-due"><span>✓</span><div><h3>今天还没有到期的知识点</h3><p>先完成一轮复习，PAI 会根据你的表现安排下一次。</p></div><button className="text-button" disabled={busy} onClick={() => start()}>探索新知识 →</button></div>}
              </>}
              {page === "topics" && <>
                <div className="section-heading"><div><h2>知识地图</h2><p>从具体知识点开始，找到理解的薄弱环节。</p></div><input className="search" aria-label="搜索知识点" placeholder="搜索知识点或标签…" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
                <div className="filters" aria-label="知识方向筛选">{(["all", ...domains] as const).map((key) => <button aria-pressed={domain === key} className={domain === key ? "selected" : ""} key={key} onClick={() => setDomain(key)}>{key === "all" ? "全部方向" : domainLabels[key]}</button>)}</div>
                <div className="topic-list">{filtered.map((topic) => <TopicRow key={topic.id} topic={topic} disabled={busy} onStart={() => start(topic.id)} />)}</div>
                {!filtered.length && <div className="card empty-state">没有匹配的知识点，请调整搜索条件。</div>}
              </>}
              {page === "history" && <>
                <div className="section-heading"><div><h2>复习记录</h2><p>最近 30 次复习。保留原始回答，回看理解的变化。</p></div><span className="subtle">共 {dashboard.stats.completedReviews} 次</span></div>
                <div className="filters" aria-label="复习记录筛选"><button className={historyFilter === "all" ? "selected" : ""} aria-pressed={historyFilter === "all"} onClick={() => setHistoryFilter("all")}>全部记录</button><button className={historyFilter === "weak" ? "selected" : ""} aria-pressed={historyFilter === "weak"} onClick={() => setHistoryFilter("weak")}>待巩固 / 错题</button></div>
                <div className="history-list">{dashboard.reviews.filter((item) => historyFilter === "all" || (item.rating !== null && item.rating < 2)).map((item) => <button key={item.id} className="card history-row" onClick={() => setReview(item)}>
                  <span className={`domain-icon ${item.domain}`}>{domainMarks[item.domain]}</span><div><h3>{item.title}</h3><p>{dateLabel(item.createdAt)} · {item.mode === "ai" ? "AI 评价" : "个人自评"}</p></div>
                  <span className={`result-badge rating-${item.rating}`}>{item.rating !== null && ratingLabels[item.rating]}</span><span className="subtle">查看反馈 →</span>
                </button>)}</div>
                {!dashboard.reviews.length && <div className="card empty-state">还没有复习记录。完成第一题，开始积累你的学习轨迹。</div>}
                {historyFilter === "weak" && dashboard.reviews.length > 0 && !dashboard.reviews.some((item) => item.rating !== null && item.rating < 2) && <div className="card empty-state">最近的复习记录中没有待巩固项，继续保持。</div>}
              </>}
              <footer className="footer"><span>PAI · 你的个人知识复习 Agent</span><span>12 个精选知识点 · {staticMode ? "数据保存在当前浏览器，不跨设备同步" : "数据保存在本机"}</span></footer>
            </>}
          </>}
        </div>
      </main>
    </div>
  );
}

function TopicRow({ topic, disabled, onStart }: { topic: TopicSummary; disabled: boolean; onStart: () => void }) {
  return <div className="card topic-row"><span className={`domain-icon ${topic.domain}`}>{domainMarks[topic.domain]}</span>
    <div className="topic-info"><h3>{topic.title} <span className="level">{topic.level}</span></h3><p>{topic.description}</p><div className="tags">{topic.tags.map((tag) => <span key={tag}>{tag}</span>)}</div></div>
    <div className="topic-state">{topic.reviewCount === 0 ? <span className="subtle">尚未复习</span> : <><span className={`result-badge rating-${topic.lastRating}`}>{topic.lastRating !== null && ratingLabels[topic.lastRating]}</span><small>{topic.nextReviewAt && (due(topic) ? "已到期，建议复习" : `下次 ${dateLabel(topic.nextReviewAt)}`)}</small></>}</div>
    <button disabled={disabled} className="button secondary" onClick={onStart}>复习 →</button>
  </div>;
}
