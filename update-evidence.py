from pathlib import Path
p=Path('evidence-export.py')
s=p.read_text(encoding='utf8')
s=s.replace("'completed_turns':turns,","'turn_settings':[{'timestamp':r.get('timestamp'),**{k:r.get('payload',{}).get(k) for k in ('turn_id','model','effort','cwd')}} for r in rows if r.get('type')=='turn_context'],'completed_turns':turns,")
p.write_text(s,encoding='utf8')
