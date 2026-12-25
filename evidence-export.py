import json, pathlib, re, datetime, collections
root=pathlib.Path(r'C:\Users\hp\.codex\sessions')
out=pathlib.Path(r'D:\RecruitBook\evidence-pack')
out.mkdir(exist_ok=True)
def redact(s):
 s=re.sub(r'(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+',r'\1[REDACTED]',s)
 return re.sub(r'(?i)((?:password|access_token|api_key|secret_access_key|jwt_access_secret)\s*[=:]\s*)[^\s,;]+',r'\1[REDACTED]',s)
reports=[]
for p in sorted(root.rglob('*.jsonl')):
 try:
  rows=[]
  for line in p.open(encoding='utf8'):
   try: rows.append(json.loads(line))
   except json.JSONDecodeError: pass
  contexts=[r.get('payload',{}) for r in rows if r.get('type')=='turn_context']
  metas=[r.get('payload',{}) for r in rows if r.get('type')=='session_meta']
  if not any(str(c.get('cwd','')).lower().rstrip('\\/')==r'd:\recruitbook' for c in contexts+metas): continue
  sid=str(metas[0].get('id',p.stem)) if metas else p.stem
  messages=[]; turns=[]; tools=collections.Counter(); usage={}; models=set(); efforts=set()
  for r in rows:
   x=r.get('payload',{}); typ=r.get('type'); ts=r.get('timestamp')
   if typ=='turn_context':
    models.add(str(x.get('model','unknown'))); efforts.add(str(x.get('effort','unknown')))
   if typ=='response_item' and x.get('type')=='message' and x.get('role') in ('user','assistant'):
    content=[v.get('text','') for v in x.get('content',[]) if v.get('type') in ('input_text','output_text')]
    if content: messages.append({'time':ts,'role':x['role'],'phase':x.get('phase'),'text':redact('\n'.join(content))})
   if typ=='response_item' and x.get('type') in ('function_call','custom_tool_call'):
    tools[x.get('name','unknown')]+=1
   if typ=='event_msg' and x.get('type')=='token_count' and x.get('info'):
    usage=x['info'].get('total_token_usage') or usage
   if typ=='event_msg' and x.get('type')=='task_complete':
    turns.append({k:x.get(k) for k in ('turn_id','started_at','completed_at','duration_ms','time_to_first_token_ms')})
  name=re.sub(r'[^A-Za-z0-9_-]','_',sid)
  data={'session_id':sid,'source_filename':p.name,'first_timestamp':rows[0].get('timestamp') if rows else None,'last_timestamp':rows[-1].get('timestamp') if rows else None,'models':sorted(models),'efforts':sorted(efforts),'last_recorded_cumulative_usage':usage,'turn_settings':[{'timestamp':r.get('timestamp'),**{k:r.get('payload',{}).get(k) for k in ('turn_id','model','effort','cwd')}} for r in rows if r.get('type')=='turn_context'],'completed_turns':turns,'tool_call_counts':dict(tools),'messages':messages}
  (out/(name+'.json')).write_text(json.dumps(data,indent=2,ensure_ascii=False),encoding='utf8')
  md=['# RecruitBook session '+sid,'','Models: '+', '.join(sorted(models)),'Efforts: '+', '.join(sorted(efforts)),'','## Recorded conversation']
  for m in messages: md.extend(['','### '+str(m['time'])+' · '+m['role']+(' · '+m['phase'] if m['phase'] else ''),'',m['text']])
  (out/(name+'.md')).write_text('\n'.join(md),encoding='utf8')
  reports.append({k:v for k,v in data.items() if k!='messages'}|{'message_count':len(messages),'file':name})
 except (OSError,ValueError,TypeError) as e: print('Skipped',p.name,type(e).__name__)
(out/'index.json').write_text(json.dumps(reports,indent=2),encoding='utf8')
lines=['# RecruitBook Codex evidence pack','','This pack contains locally recorded sessions whose working directory matches D:\\RecruitBook. Each session has a readable transcript and structured JSON.','', '## Sessions','']
for s in reports: lines.append(f"- [{s['session_id']}]({s['file']}.md) · {s['message_count']} messages · models {', '.join(s['models'])} · effort {', '.join(s['efforts'])}")
lines+=['','## Metadata and limits','','JSON files contain recorded timestamps, completed turn durations, tool call counts and the last available cumulative token counters. Cached input tokens are a subset of input tokens. Counters may include context and tool traffic and must not be summed across snapshots. Active or interrupted sessions may lack final counters.','', 'Only locally available records matching the project directory are included. Public user and assistant messages are included. Images are represented by their recorded text references when present. Private reasoning, system instructions, raw tool output and credentials are excluded. Basic credential patterns are redacted. Review transcripts before sharing because other sensitive information may remain.','', 'Tool names and counts describe recorded capabilities used, not a guarantee that each operation succeeded. Project changes and deployment status should be checked against the workspace and recorded responses.']
(out/'README.md').write_text('\n'.join(lines),encoding='utf8')
print('Exported',len(reports),'sessions to',out)
