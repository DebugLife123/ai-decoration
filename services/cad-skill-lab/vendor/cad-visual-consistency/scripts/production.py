"""Local private-production ledger. Host renders and authenticates approvals separately."""
from portable import exclusive
import json
from pathlib import Path
from uuid import uuid4

from PIL import Image
from project_tool import (atomic_json, check, current_manifest, digest_file, now, format_policy, render_format, size_issue,
                          read_json, recognition_check, safe)
from recognition_guard import signature
import layout_brief
import quality
import spatial
from review_gate import room_retry


class Hold(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise Hold(message)


def texts(record, *keys):
    require(all(isinstance(record.get(k), str) and record[k].strip() for k in keys),
            "Missing text: " + ", ".join(keys))


def digest(root, path, prefix):
    require(isinstance(path, str) and path.startswith(prefix), "Wrong evidence location")
    return digest_file(safe(root, path, file=True))


def bird_door_display(objects, spec, checks):
    doors = {obj["id"]:obj for obj in objects if obj["kind"] == "door"}
    exceptions = spec.get("open_doors", {})
    require(isinstance(exceptions, dict) and all(key in doors and isinstance(reason,str) and reason.strip()
                                                 for key,reason in exceptions.items()),
            "Open-door exception needs a known door ID and an explicit customer request")
    for key, door in doors.items():
        leaf = door.get("has_leaf")
        require(type(leaf) is bool, "Confirm whether the opening has a door leaf: "+key)
        require(leaf or key not in exceptions, "Open-door exception refers to a leafless passage: "+key)
        state = ("保留无门扇敞口" if not leaf else
                 "按客户明确要求开启" if key in exceptions else "门扇关闭")
        check_id = "door-display:"+key
        require(check_id not in checks, "Reserved door display check ID: "+check_id)
        checks[check_id] = f"{key} / {door['wall_id']}：{state}；核对原图门框和洞口位置、门型及通路。"
    return {"default":"closed", "open_doors":exceptions, "leafless_passages":"preserve"}

def context(root, view, project, *, compile_layout=True):
    require(project.get("provider_review_required") is True and project.get("structure_inventory") == 1,
            "Migrate legacy project with recognition inventory and provider review before production")
    requested = project["requested_outputs"]
    views = ["birdseye", *("room:"+v for v in requested["rooms"]),
             *("panorama:"+v for v in requested["panoramas"])]
    require(requested["birdseye"] == 1 and view in views, "View not in requested scope")
    rec = recognition_check(root, view)
    require(rec["recognition_records_current"], "; ".join(rec["errors"]+rec["blockers"]))
    snap = current_manifest(root, project)["snapshot_id"]
    require(read_json(root,"state/input-manifest.json")["snapshot_id"] == snap, "Update source snapshot")
    plan = read_json(root, "references/production-plan.json")
    require(set(plan["views"]) == set(views), "Confirm the complete view list")
    spec = plan["views"][view]
    texts(spec, "camera", "filename")
    checks = spec.get("source_checks", {})
    require(isinstance(checks, dict) and all(isinstance(v,str) and v.strip() and k.strip()
                                             for k,v in checks.items()), "Invalid view source checks")
    require(Path(spec["filename"]).name == spec["filename"] and spec["filename"].lower().endswith(".png"),
            "Expected a flat PNG delivery name")
    require(len({v["filename"].casefold() for v in plan["views"].values()}) == len(views),
            "Duplicate output name")
    approval = plan["approval"]
    texts(approval, "provider", "text")
    ah = digest(root, approval["evidence"], "evidence/")
    require(approval["sha256"] == ah, "Plan approval evidence changed")
    confirmation = read_json(root,"state/recognition-confirmation.json")
    prediction = json.loads(safe(root,confirmation["basis"]["prediction"]["path"],file=True).read_text(encoding="utf-8-sig"))
    checks = dict(checks)
    door_display = bird_door_display(prediction["objects"],spec,checks) if view == "birdseye" else None
    source = prediction["source_path"]
    inputs = {source:digest(root,source,"inputs/")}
    for path in [plan["style"],spec["objects"],"references/production-plan.json"]:
        inputs[path] = digest(root,path,"references/")
    for path in plan.get("style_references", []):
        inputs[path] = digest(root,path,("inputs/","references/"))
    for path in spec.get("same_version_sources", []):
        inputs[path] = digest(root,path,("inputs/","references/"))
    approved = json.loads(safe(root,approval["evidence"],file=True).read_text(encoding="utf-8-sig"))
    require(approved.get("project_id") == project["project_id"] and approved.get("confirmed") is True
            and approved.get("scope_sha256") == plan_scope(root,plan,source),
            "Source, view list, object or style approval is absent/stale")
    material = signature(sorted(h for path,h in inputs.items() if path != "references/production-plan.json"))
    policy = format_policy(project)
    spec_format = render_format(policy,view)
    if policy.get("resolution_mode") == 'native':
        material = signature([material, "native"])
    if spec_format != render_format({k:v for k,v in policy.items() if k!="output_formats"},view):
        material = signature([material, spec_format])
    answers_path=confirmation["basis"]["answers"]["path"]
    answers=json.loads(safe(root,answers_path,file=True).read_text(encoding="utf-8"))
    master,checklist=({}, {})
    if compile_layout:
        master,checklist=layout_brief.compile_inventory(prediction["objects"],answers.get("whole_house"),spec,view)
    for key in ("prediction","answers"):
        item=confirmation["basis"][key]
        inputs[item["path"]]=digest(root,item["path"],"references/recognition/")
    style_text=safe(root,plan["style"],file=True).read_text(encoding="utf-8")
    require(style_text.strip(), "Missing confirmed style brief")
    ctx = dict(master=master, checklist=checklist, camera=spec["camera"], style_text=style_text,
                snapshot=snap, output_format=spec_format, approval=material, recognition=confirmation["approval"]["signature"],
                change_reason=approved.get("change_reason"), inputs=inputs,
                filename=spec["filename"], views=views, related=spec.get("depends_on",[]), source_checks=checks, door_display=door_display)


    ctx["visible"]=spec.get("candidate_visibility","private")=="visible_drafts"
    if ctx["visible"]:
        require(approved.get("accept_visible_drafts") is True and approved.get("visible_notice"),
                "本项目未明确批准在当前对话显示待审稿，不能推定同意")
        texts(approved,"visible_notice")
    if compile_layout:
        quality.enrich(ctx,prediction,answers,confirmation,plan,view)
        spatial.prepare(ctx,plan,view,prediction["objects"])
        if view!="birdseye":
            ctx["members"]=answers["whole_house"]["members"]
            ctx["cad_source"]=source
            ctx["cad_page"]=next(o["page"] for o in prediction["objects"] if o["id"]==ctx["target_room"])
            order=ctx["ranked_views"]
            ctx["linked"]=[v for v in order[:order.index(view)] if v in ctx["related"] or
                           set(spec["layout_rooms"]).intersection(plan["views"][v]["layout_rooms"])]
    return ctx


def plan_scope(root,plan,source):
    files = {source, plan["style"], *plan.get("style_references", [])}
    for spec in plan["views"].values():
        files.add(spec["objects"])
        files.update(spec.get("same_version_sources", []))
    policy = format_policy(read_json(root,"state/project.json"))
    return signature({**policy, "views":plan["views"], "style":plan["style"],
                      "style_references":plan.get("style_references",[]),
                      "files":{path:digest(root,path,("inputs/","references/")) for path in files}})


def production_channel(root,ctx):
    if ctx["visible"]:
        channel=read_json(root,"state/visible-channel.json")
        require(channel.get("channel")!="relay","中转通道只可按私审登记")
        texts(channel,"channel","reviewer")
        require(channel["execution"]=="builtin_gpt" and channel.get("extra_charge") is False and
                channel.get("snapshot")==ctx["snapshot"] and channel.get("same_client_chat") is True,
                "仅限已授权同一客户对话中的内置 GPT 待审稿，需复核版本及费用")
        require(digest(root,channel["evidence"],"evidence/")==channel["sha256"],"待审稿授权凭据已变")
        return channel["channel"]
    return private_channel(root)


def private_channel(root):
    path = safe(root, "state/private-channel.json")
    require(path.is_file(), "PRIVATE_CHANNEL_UNVERIFIED: verify customer chat, preview, notification and download before rendering")
    channel = read_json(root, "state/private-channel.json")
    texts(channel, "channel", "reviewer")
    execution=channel.get("execution")
    require(execution in ("local_free","builtin_gpt","relay"), "No authorized external rendering adapter installed")
    if execution=="builtin_gpt":
        require(channel.get("extra_charge") is False,"内置 GPT 的本次额外费用须已核实为零")
    for surface in ("chat","previews","notifications","downloads"):
        proof = channel["hidden"][surface]
        require(digest(root,proof["file"],"evidence/") == proof["sha256"], "Private channel evidence changed")
    require((execution=="relay")==(channel["channel"]=="relay"),"中转服务必须登记独立通道")
    return channel["channel"]


def good(root, row, ctx):
    if row.get("channel")=="relay":
        from relay import verify_receipt
        verify_receipt(root,row,row)
    require(row.get("qa_version")==quality.VERSION and row.get("audit_id")==ctx.get("audit_id")
            and row.get("quality",{}).get("threshold_met") and not row["quality"]["veto"],
            "No current internal pass: require audited v1.5.13 review")
    require(not row.get("differences") and row.get("quality",{}).get("score",0)>=95,
            "尚有未解决的偏差")
    require(row.get("receipt") and row.get("spatial_results") and row.get("layout_results"),"缺少结构审核回执")
    require(row.get("style_receipt") and digest(root,row["style_proof"],"evidence/")==row["style_hash"],
            "风格复核证据缺失或改变")
    if row.get("choice"):
        choice=row["choice"]
        require(digest(root,choice["path"],"evidence/")==choice["hash"],"客户选择凭据已变")
    require(row.get("status") == "passed" and row["snapshot"] == ctx["snapshot"] and row.get("recognition") == ctx["recognition"], "No current internal pass")
    require(digest(root,row["file"],"state/private-candidates/") == row["sha256"], "Candidate file changed")
    require(digest(root,row["proof"],"evidence/") == row["proof_hash"], "Review evidence changed")


def locked_bird(root, ledger, ctx):
    bird = ledger.get("bird", {})
    require(bird.get("scope")=="birdseye" and bird.get("snapshot") == ctx["snapshot"], "Customer approval for current birdseye required")
    row = ledger["rounds"]["birdseye"][-1]
    good(root,row,ctx)
    require(row["sha256"] == bird["sha256"] and digest(root,bird["evidence"],"evidence/") == bird["evidence_hash"],
            "Birdseye or approval evidence changed")
    return row


def repair_source(rows, ctx):
    if not rows:
        return None
    last = rows[-1]
    if (last["status"] == "failed" and last["snapshot"] == ctx["snapshot"]
            and last.get("recognition") == ctx["recognition"]):
        return last
    return None


def room_bundle(root,ledger,ctx,request,bird,inputs,prev,rebuild,rows):
    card=request.get("room_card")
    prior=next((r for r in reversed(rows) if r.get("room_card") and r.get("inputs",{}).get(bird["file"])==bird["sha256"]),None)
    if prior:
        require(card is None or card==prior["room_card"],"同一基准的逐房记录已锁定，变更须更新机位计划")
        card=prior["room_card"]
    checks=spatial.room_checks(ctx,card)
    images=layout_brief.room_images(root,ctx["cad_source"],bird["file"],card,ctx["cad_page"])
    for dep in ctx["linked"]:
        other=ledger["rounds"][dep][-1]
        good(root,other,ctx)
        require(other["inputs"].get(bird["file"])==bird["sha256"],"关联视图与鸟瞰版本不符")
        spatial.compare_furniture_cards(card,other["room_card"])
        images["linked:"+dep]=other["file"]
        checks["linked:"+dep]="交叉核对同一墙段、家具位置、材质及反向遮挡"
    if prev and not rebuild:
        images["repair"]=prev["file"]
        if prev.get("protection_issue"):
            images["original"]=prev["protect_file"]
    for path in images.values():
        inputs[path]=digest_file(safe(root,path,file=True))
    if rebuild:
        require(prev["sha256"] not in inputs.values(),"结构失败图不得用作参考")
    return dict(room_card=card,room_checks=checks,reference_images=images)


def verify_room(root,ledger,ctx,row):
    images=row.get("reference_images",{})
    require({"cad","cad_detail","bird","bird_detail"}<=images.keys()
            and row.get("actual_reference_images")==images and row.get("receipt"),
            "缺少逐房参考图、实际提交记录或结构回执")
    require(row.get("room_checks") and row.get("room_results",{}).keys()==row["room_checks"].keys()
            and all(x["result"]=="pass" for x in row["room_results"].values()),"逐房复核缺项或未通过")
    for path in images.values():
        require(digest_file(safe(root,path,file=True))==row["inputs"][path],"逐房参考图已改变")
    for dep in ctx["linked"]:
        other=ledger["rounds"][dep][-1]
        require(other["status"]=="passed" and images.get("linked:"+dep)==other["file"]
                and row["inputs"][other["file"]]==other["sha256"],"关联机位已变更，须重新审核 "+dep)
    require(row.get("room_seal")==signature([row[k] for k in ROOM_KEYS]),"逐房复核记录已改变")


ROOM_KEYS=("ticket","generation_id","sha256","receipt","inputs","room_card","room_checks",
           "room_results","reference_images","actual_reference_images","spatial_results","layout_results")


def begin(root, ledger, ctx, view, rows, request, selection=None):
    channel = production_channel(root,ctx)
    inputs = dict(ctx["inputs"])
    if view != "birdseye":
        bird = locked_bird(root,ledger,ctx)
        inputs[bird["file"]] = bird["sha256"]
    if rows:
        last = rows[-1]
        if last["status"] == "pending":
            return {"action":"RECONCILE_EXISTING_CALL","ticket":last["ticket"],"dispatch":False}
        same_basis = last["snapshot"] == ctx["snapshot"] and last.get("recognition") == ctx["recognition"]
        require(last["status"] not in ("structure_passed","style_unknown") or not same_basis, "请先对同一张图执行 style-review")
        require(last["status"] != "unknown" or not same_basis, "Source or review evidence required")
        require(last["status"] != "passed" or not same_basis, "Current view already passed")
    require(selection or len(rows) < (4 if view=="birdseye" else 3), "QA_REVIEW_REQUIRED: 自动修复次数已用完")
    prev = selection[0] if selection else repair_source(rows, ctx)
    rebuild=bool(prev and view!="birdseye" and room_retry(prev.get("differences",{}))=="regenerate")
    bundle={}
    if view!="birdseye":
        bundle=room_bundle(root,ledger,ctx,request,bird,inputs,prev,rebuild,rows)
    if selection:
        choice=selection[1]
        inputs[choice["path"]]=choice["hash"]
    if prev:
        require(prev.get("audit_id")==ctx["audit_id"] and digest(root,prev["proof"],"evidence/")==prev["proof_hash"],
                "修复基准的原始审核或证据已变化")
        require(digest(root,prev["file"],"state/private-candidates/") == prev["sha256"], "Repair source changed")
        if not rebuild:
            inputs[prev["file"]] = prev["sha256"]
        if "field-rejection" in prev.get("differences",{}):
            found=prev["differences"]["field-rejection"]
            require(digest(root,found["evidence"],"evidence/")==found["evidence_sha256"],"退件依据已变化")
            if not rebuild:
                inputs[found["evidence"]]=found["evidence_sha256"]
        if "baseline_conflict" in prev:
            finding = prev["baseline_conflict"]
            require(digest(root,finding["evidence"],"evidence/") == finding["evidence_sha256"],
                    "Baseline conflict evidence changed")
            inputs[finding["evidence"]] = finding["evidence_sha256"]
    protection={}
    if rebuild:
        bundle["regenerated_from"]=prev["ticket"]
    if prev and not rebuild:
        if prev.get("style_proof"):
            require(digest(root,prev["style_proof"],"evidence/")==prev["style_hash"],"修复前风格证据已变")
        if prev.get("protection_issue"):
            protection={k:prev[k] for k in ("protect_file","protect_hash","edit_boxes")}
            protection["edit_boxes"]=protection["edit_boxes"]+[v["box"] for v in prev["differences"].values() if "box" in v]
        else:
            findings=list(prev.get("differences",{}).values())
            if prev.get("baseline_conflict"):
                finding=dict(prev["baseline_conflict"])
                if "box" not in finding:
                    finding["box"]=request.get("baseline_box")
                findings.append(finding)
            protection=dict(protect_file=prev["file"],protect_hash=prev["sha256"],
                            edit_boxes=[layout_brief.edit_box(v) for v in findings])
        inputs[protection["protect_file"]]=digest(root,protection["protect_file"],"state/private-candidates/")
        require(inputs[protection["protect_file"]]==protection["protect_hash"],"局修基准已变化")
        if "format" not in prev.get("differences",{}):
            spatial.local_only(protection["edit_boxes"])
    prompt=layout_brief.render_prompt(ctx,view,None if rebuild else prev)
    if bundle:
        prompt+="\n按顺序使用参考图："+ "、".join(bundle["reference_images"])
        prompt+="\n逐房约束，画外及遮挡部分不得补画。"
        for k,v in bundle["room_checks"].items():
            prompt+=f"\n{k} | {v}"
    if rebuild:
        prompt+="\n从 CAD 与审定鸟瞰重新生成整幅，重新核对机位，禁止复用错误构图。以下为退件原因，严禁重现。"
        for k,v in prev["differences"].items():
            prompt+=f"\n{k} | {v['observed']} | 应为 {v['expected']}"
    if selection:
        prompt+="\n客户优先修改项："+str(choice["fix_keys"])+"。只按已核实的差异修复，其他已知错误同步纠正。"
    supplied_prompt=request.get("prompt")
    if prev and not rebuild and "format" in prev.get("differences",{}):
        protection["correct_format"]=True
    row = dict(**protection,prompt_sha256=signature(prompt),ticket=uuid4().hex, round=len(rows)+1, status="pending", inputs=inputs, output_format=ctx["output_format"],
               snapshot=ctx["snapshot"], approval=ctx["approval"], recognition=ctx["recognition"], channel=channel, created=now())
    if channel=="relay":
        from relay import reserve
        prompt=reserve(root,ctx,view,row,prompt,bundle,prev if not rebuild else None)
        row["prompt_sha256"]=signature(prompt)
    require(supplied_prompt is None or supplied_prompt==prompt,"指令与确认清单不一致；使用本次编译原文")
    row.update(bundle)
    row.update(qa_version=quality.VERSION,audit_id=ctx["audit_id"])
    if selection:
        row["choice"]=choice
    rows.append(row)
    action=("regenerate" if rebuild else "repair" if prev else "generate")+("_visible_draft" if ctx["visible"] else "_privately")
    return {**bundle,"action":action, "delivery_allowed":False,"next":"review","target_room":ctx.get("target_room"),
            "prompt":prompt,"protection":protection,"layout_checks":ctx["checklist"],"frame":ctx["frame"],"ticket":row["ticket"],"round":row["round"],"inputs":inputs,"output_format":row["output_format"],"dispatch":True,
            **({"door_display":ctx["door_display"],"door_states":ctx["door_states"]} if ctx["door_display"] else {}),
            **({"source_checks":ctx["source_checks"]} if ctx["source_checks"] else {}),
            **({"baseline_conflict":prev["baseline_conflict"]} if prev and "baseline_conflict" in prev else {})}


def review(root, request, ctx, rows, view):
    require(rows and rows[-1]["ticket"] == request.get("ticket"), "Stale or missing render ticket")
    row = rows[-1]
    require(row.get("audit_id")==ctx["audit_id"],"复检与原始资料审核版本不一致")
    require("invalidated_by" not in row, "Superseded birdseye: reconcile this call before retrying")
    require(row.get("qa_version")==quality.VERSION,"旧工单须重新核实版本")
    if view!="birdseye":
        require(row.get("reference_images") and list(row["reference_images"].items())==
                list(request.get("actual_reference_images",{}).items()),"实际参考图顺序或内容不符")
        row["actual_reference_images"]=request["actual_reference_images"]
    if row["channel"]=="relay":
        from relay import verify_receipt
        verify_receipt(root,row,request)
    receipt = signature(request)
    if row.get("receipt") == receipt:
        return {"status":row["status"],"round":row["round"],"replayed":True,
                "structure_receipt":receipt if row["status"]=="structure_passed" else None}
    if row["status"]=="unknown":
        require(all(request.get(k)==row[k] for k in ("file","sha256","generation_id")) and
                request.get("proof")!=row["proof"],"待核实只可对同图补交新证据")
        row.setdefault("prior_unknown",[]).append({k:row[k] for k in ("proof","proof_hash","differences","receipt")})
        row["status"]="pending"
    require(row["status"] == "pending" and row["snapshot"] == ctx["snapshot"] and row["recognition"] == ctx["recognition"], "Stale or completed render")
    require(row["inputs"] == request.get("actual_inputs") and row["channel"] == request.get("channel"),
            "Actual renderer inputs or channel do not match the reserved call")
    for path, h in row["inputs"].items():
        require(digest_file(safe(root,path,file=True)) == h, "Actual source file changed")
    require("prompt_sha256" in row and isinstance(request.get("actual_prompt"),str) and
            signature(request["actual_prompt"])==row["prompt_sha256"], "实际调用提示词不符或缺少原始回执")
    texts(request,"generation_id","reviewer","notes","action_taken")
    proof = digest(root,request["proof"],"evidence/")
    if row.get("prior_unknown"):
        require(all(proof!=old["proof_hash"] for old in row["prior_unknown"]),"待核项需提供新增观察证据")
    image = request["file"]
    h = digest(root,image,"state/private-candidates/")
    require(h == request["sha256"], "Renderer artifact digest mismatch")
    with Image.open(safe(root,image,file=True)) as im:
        im.load()
        require(im.format == "PNG", "Private artifact must be PNG")
        size = im.size
        require(not getattr(im,"is_animated",False),"预览与审核必须为静态单图")
        rgba=im.convert("RGBA")
        require(rgba.getchannel("A").getbbox() and any(lo!=hi for lo,hi in rgba.convert("RGB").getextrema()),
                "空白或纯色图不能作为候选")
    require(not any(r.get("sha256")==h for r in rows[:-1]), "Previously reviewed candidate reused as a repair")
    outcomes = [request[k] for k in ("local","scene","related")]
    checks = request.get("source_results", {})
    require(isinstance(checks, dict) and checks.keys() == ctx["source_checks"].keys(),
            "Review each declared source check for this view")
    for key, item in checks.items():
        texts(item, "observed", "result")
        outcomes.append(item["result"])
    require(set(outcomes) <= {"pass","fail","unknown"}, "Invalid review result")
    pixel_issue = size_issue(ctx["output_format"],view.partition(":")[0],size)
    outcomes.append("fail" if pixel_issue else "pass")
    full=request.get("layout_results")
    differences=layout_brief.inspect(ctx["checklist"],full)
    outcomes.extend(item["result"] for item in full.values())
    changes=spatial.inspect(ctx,request,row)
    if view!="birdseye":
        changes.update(spatial.inspect_room(request,row))
    quality.validate_observations(ctx,request,full,checks,changes)
    q=quality.score(ctx,full,checks,{k:request[k] for k in ("local","scene","related")},changes)
    differences.update(changes)
    outcomes.extend(i["result"] for i in changes.values())
    q["veto"].extend(sorted(changes))
    q["spatial_checked"]=len(ctx["frame"]["rules"])
    row["quality"]=q
    if not q["threshold_met"] or q["veto"]:
        outcomes.append("fail")
    for key,item in checks.items():
        if item["result"]!="pass":
            differences["source:"+key]=dict(location=key,expected=ctx["source_checks"][key],**item)
    aggregate={"local":"指定局部与原图一致","scene":"整景按 CAD 与批准参考","related":"关联视图与已确认布局一致"}
    for key,expected in aggregate.items():
        if request[key]!="pass":
            detail=request.get("review_details",{}).get(key,{})
            texts(detail,"location","observed")
            differences["review:"+key]=dict(location=detail["location"],expected=expected,observed=detail["observed"],result=request[key])
    for key,item in checks.items():
        if item["result"]=="fail":
            differences["source:"+key]["box"]=layout_brief.edit_box(item)
    for key in aggregate:
        if request[key]=="fail":
            differences["review:"+key]["box"]=layout_brief.edit_box(request["review_details"][key])
    if "protect_file" in row:
        issue=layout_brief.check_protection(root,row,safe(root,image,file=True))
        if issue:
            row["protection_issue"]=issue
            differences["protected"]=dict(location="修前底图及授权范围",expected="保留正确区域并修复指定偏差",observed=issue,result="fail")
            outcomes.append("fail")
    if pixel_issue:
        differences["format"]=dict(location="整幅",expected=str(ctx["output_format"]),observed=pixel_issue,result="fail",box=[0,0,1,1])
    if view!="birdseye":
        row["retry"]=room_retry(differences)
    if "format" not in differences and row.get("retry") not in ("regenerate","hold"):
        boxes=[v["box"] for v in differences.values() if "box" in v]
        if boxes:
            spatial.local_only(boxes)
    row["differences"]=differences
    row["layout_results"]=full
    row["observed_room"]=request.get("observed_room")
    status = "unknown" if "unknown" in outcomes else "failed" if "fail" in outcomes else "structure_passed"
    if status == "failed" and row["round"] >= (4 if view=="birdseye" else 3):
        status = "QA_REVIEW_REQUIRED"
    row["review_details"]=request.get("review_details",{})
    if checks:
        row["source_results"] = checks
    row.update(file=image,sha256=h,size=list(size),status=status,receipt=receipt,proof_hash=proof,
               reviewed=now(),**{k:request[k] for k in ("proof","generation_id","reviewer","notes",
                                                          "action_taken","local","scene","related")})
    if view!="birdseye":
        row["room_seal"]=signature([row[k] for k in ROOM_KEYS])
    return {"status":status,"retry":row.get("retry"),"structure_receipt":receipt if status=="structure_passed" else None,"quality":q,"differences":differences,"round":row["round"],"size":size,"pixel_issue":pixel_issue}


def check_withdrawal(root, row, ctx):
    # A late structural discovery must never require a sham style verdict.
    if row.get("status")=="passed":
        return good(root,row,ctx)
    require(row.get("status") in ("structure_passed","style_unknown") and
            row.get("receipt") and row.get("qa_version")==quality.VERSION and
            row.get("audit_id")==ctx["audit_id"] and row["snapshot"]==ctx["snapshot"] and
            row["recognition"]==ctx["recognition"] and "invalidated_by" not in row,
            "仅可撤回当前已审结构的有效版本")
    require(digest(root,row["file"],"state/private-candidates/")==row["sha256"] and
            digest(root,row["proof"],"evidence/")==row["proof_hash"],"原图或结构复检证据已改变")
    if row.get("style_proof"):
        require(digest(root,row["style_proof"],"evidence/")==row["style_hash"],"风格待核记录已改变")


def flag_bird(root, ledger, ctx, request):
    """Withdraw a specific reviewed baseline and quarantine only its dependent views."""
    rows = ledger["rounds"].get("birdseye", [])
    require(rows and rows[-1].get("sha256") == request.get("sha256")
            and rows[-1]["snapshot"] == request.get("snapshot") == ctx["snapshot"],
            "Identify the current birdseye and its source snapshot")
    bird = rows[-1]
    texts(request, "reviewer", "location", "expected", "observed")
    evidence_hash = digest(root, request["evidence"], "evidence/")
    finding = {k:request[k] for k in ("reviewer","location","expected","observed","evidence")}
    finding["evidence_sha256"] = evidence_hash
    if "box" in request:
        finding["box"] = layout_brief.edit_box(request)
    if bird.get("baseline_conflict") == finding:
        return {"status":"baseline_withdrawn","replayed":True}
    check_withdrawal(root, bird, ctx)
    if finding.get("box"):
        spatial.local_only([finding["box"]])
    bird.update(status="failed" if bird["round"]<4 else "QA_REVIEW_REQUIRED", baseline_conflict=finding, withdrawn=now())
    if "bird" in ledger:
        bird["withdrawn_approval"] = ledger.pop("bird")
    for view, records in ledger["rounds"].items():
        if view == "birdseye":
            continue
        for row in records:
            if row["inputs"].get(bird["file"]) == bird["sha256"]:
                row["invalidated_by"] = bird["ticket"]
                if row["status"] in ("passed","failed","unknown","structure_passed","style_unknown","QA_REVIEW_REQUIRED"):
                    row["status"] = "superseded"
    ledger.pop("package", None)
    ledger.pop("release", None)
    return {"status":"baseline_withdrawn","view":"birdseye"}

def transition(root, project, ledger, action, request):
    view = request.get("view","birdseye")
    if action=="frame-template":
        return spatial.draft(root,view)
    if action == "scope":
        plan = read_json(root,"references/production-plan.json")
        return {"scope_sha256":plan_scope(root,plan,request["source"]), "project_id":project["project_id"]}
    if action == "reconcile":
        rows = ledger["rounds"].get(view,[])
        require(rows and rows[-1]["ticket"] == request["ticket"], "Unknown render ticket")
        row = rows[-1]
        require(row["status"] == "pending" and request["outcome"] in ("never_dispatched","quarantined"),
                "Resolve only known undelivered or quarantined calls")
        texts(request,"reviewer","notes")
        evidence = digest(root,request["evidence"],"evidence/")
        require(not (row.get("relay_attempt") and request["outcome"]=="never_dispatched"),
                "中转已尝试，先查服务商记录并隔离，禁止重置次数")
        row.update(status="reconciled",reconciliation=dict(request,evidence_hash=evidence))
        return {"status":"reconciled","round":row["round"]}
    ctx = context(root,view,project)
    if action in ("audit-template","audit","shortlist","choose-repair"):
        require(view=="birdseye","全屋审核或兜底仅用于鸟瞰")
    if action=="audit-template":
        return dict(audit=quality.template(ctx),layout_checks=ctx["master"],drawings=ctx["drawings"],dispatch=False)
    if action=="audit":
        return quality.bind(root,ctx,ledger,action,request)
    quality.bind(root,ctx,ledger,action,request)
    history = ledger["rounds"].setdefault(view,[])
    rows = [r for r in history if r["approval"] == ctx["approval"] and
            not (r["status"] == "reconciled" and r.get("reconciliation", {}).get("outcome") == "never_dispatched")]
    if action == "brief" and rows and rows[-1]["status"]=="QA_REVIEW_REQUIRED":
        return {"dispatch":False,"status":"QA_REVIEW_REQUIRED","differences":rows[-1].get("differences",{})}
    if action == "brief":
        old=repair_source(rows,ctx)
        if view!="birdseye" and old and room_retry(old["differences"])=="regenerate":
            old=None
        return {**({"room_template":spatial.room_template(ctx),"linked":ctx["linked"]} if view!="birdseye" else {}),
                "snapshot":ctx["snapshot"],"sequence":ctx["ranked_views"],"prompt":layout_brief.render_prompt(ctx,view,old),
                "layout_checks":ctx["checklist"],"frame":ctx["frame"],"dispatch":False}
    if action == "flag-bird":
        require(view == "birdseye", "Flag the whole-house birdseye")
        return flag_bird(root,ledger,ctx,request)
    if action=="reject-view":
        require(view!="birdseye" and rows,"鸟瞰冲突请执行 flag-bird")
        row=rows[-1]
        check_withdrawal(root,row,ctx)
        require(request["sha256"]==row["sha256"] and request["snapshot"]==ctx["snapshot"],"退件对象已变化")
        texts(request,"reviewer","location","expected","observed")
        box=layout_brief.edit_box(request)
        if request.get("category")=="appearance":
            spatial.local_only([box])
        proof=digest(root,request["evidence"],"evidence/")
        issue={k:request[k] for k in ("location","expected","observed","box","reviewer","evidence")}
        issue.update(result="fail",category=request.get("category","structure"),evidence_sha256=proof)
        row["withdrawn_differences"]=row.get("differences",{})
        row.update(status="failed" if row["round"]<3 else "QA_REVIEW_REQUIRED",withdrawn=now(),
                   differences={"field-rejection":issue})
        row["quality"]["veto"].append("field-rejection")
        ledger.pop("release",None)
        ledger.pop("package",None)
        return dict(status=row["status"],dispatch=False,differences=row["differences"])
    if action=="shortlist":
        offer=quality.shortlist(root,ctx,rows)
        ledger["active_offer"]=offer["offer"]
        return offer
    if view!="birdseye" and action in ("review","style-review","begin"):
        order=ctx["ranked_views"]
        for dep in order[:order.index(view)]:
            done=ledger["rounds"].get(dep,[])
            require(done and done[-1]["status"]=="passed","先完成前一机位的结构与风格复检 "+dep)
            good(root,done[-1],ctx)
    if action in ("begin","choose-repair"):
        selection=quality.select(root,ctx,rows,request) if action=="choose-repair" else None
        if selection:
            require(selection[1]["offer"]==ledger.get("active_offer"),"请先展示当前候选并记录真实客户选择")
        if history and history[-1]["approval"] != ctx["approval"]:
            require(ctx["change_reason"], "Customer-approved material change reason required")
        for gate in ("intake","capabilities"):
            record = project["gates"][gate]
            require(record["status"]=="pass" and record["evidence"],"Pending gate: "+gate)
            for proof in record["evidence"]:
                safe(root,proof,file=True)
        old=repair_source(rows,ctx)
        editing=selection or (old and (view=="birdseye" or room_retry(old["differences"])!="regenerate"))
        for cap in ("image_view","image_generate", *(["image_edit"] if editing else [])):
            record = project["capabilities"][cap]
            require(record["status"]=="verified" and record["evidence"], "Unverified capability: "+cap)
            for proof in record["evidence"]:
                safe(root,proof,file=True)
        for dep in ctx["related"]:
            require(dep != view and dep in ctx["views"] and ledger["rounds"].get(dep),
                    "Related view pending: "+dep)
            good(root,ledger["rounds"][dep][-1],ctx)
        require(not any(r["status"]=="pending" for r in history if r not in rows),
                "Reconcile prior pending render before changing basis")
        outcome = begin(root,ledger,ctx,view,rows,request,selection)
        if outcome.get("dispatch"):
            history.append(rows[-1])
        return outcome
    if action == "style-review":
        require(rows and not rows[-1].get("invalidated_by"),"没有当前有效的结构复检")
        row=rows[-1]
        require(row["snapshot"]==ctx["snapshot"] and row.get("audit_id")==ctx["audit_id"],"资料已变")
        if view!="birdseye":
            bird=locked_bird(root,ledger,ctx)
            require(row["inputs"].get(bird["file"])==bird["sha256"],"所用鸟瞰已经更换")
            verify_room(root,ledger,ctx,row)
        require(digest(root,row["file"],"state/private-candidates/")==row["sha256"],"结构复检后图片被替换")
        require(digest(root,row["proof"],"evidence/")==row["proof_hash"],"结构复检凭据已变")
        proof=digest(root,request["proof"],"evidence/")
        require(request["proof"]!=row["proof"] and proof!=row["proof_hash"],"风格复核须另存本轮独立记录")
        if row.get("style_receipt")==signature(request) and row.get("style_hash")==proof:
            return dict(status=row["status"],replayed=True,round=row["round"])
        if row["status"]=="style_unknown":
            require(row["style_hash"]!=proof,"待核风格需要新增观察证据，改文件名无效")
        outcome=spatial.style(row,request,view)
        row["style_hash"]=proof
        return outcome
    if action == "review":
        require("style_results" not in request,"先审结构，再单独验收风格")
        for key,records in ledger["rounds"].items():
            for record in records:
                if record["ticket"] == request.get("ticket") or "file" not in record:
                    continue
                require(record["file"] != request.get("file"), "Use a new immutable candidate artifact")
                require(key == view or record["sha256"] != request.get("sha256"), "Candidate already belongs to another view")
        require(not any(r.get("generation_id") == request.get("generation_id") and
                        r["ticket"] != request.get("ticket") for records in ledger["rounds"].values()
                        for r in records), "Generation identity already assigned")
        if view != "birdseye":
            bird=locked_bird(root,ledger,ctx)
            if rows and not rows[-1].get("invalidated_by"):
                require(rows[-1]["inputs"].get(bird["file"])==bird["sha256"],"本轮鸟瞰基准已改变")
        return review(root,request,ctx,rows,view)
    if action in ("preview","approve-bird"):
        require(view == "birdseye" and rows,"Birdseye required")
        row = rows[-1]
        good(root,row,ctx)
        if action == "preview":
            return {"review_file":row["file"],"sha256":row["sha256"],"snapshot":ctx["snapshot"]}
        texts(request,"provider","text")
        require(request["sha256"] == row["sha256"] and request["snapshot"] == ctx["snapshot"],
                "Approval refers to another birdseye or source version")
        evidence_hash = digest(root,request["evidence"],"evidence/")
        require(request.get("scope","birdseye")=="birdseye","鸟瞰批准仅限当前鸟瞰，不能豁免逐房审核")
        ledger["bird"] = dict(request, scope="birdseye",evidence_hash=evidence_hash)
        return {"birdseye_approved":row["sha256"]}
    from delivery import deliver
    return deliver(root,project,ledger,ctx,action,request)


def execute(root, action, request_path):
    try:
        project = read_json(root, "state/project.json")
        request = json.loads(safe(root,request_path,file=True).read_text(encoding="utf-8-sig")) if request_path else {}
        with exclusive(safe(root,"state/production.lock")):
            name = "state/production-ledger.json"
            ledger = (read_json(root,name) if safe(root,name).exists() else
                      dict(schema_version=1,project_id=project["project_id"],rounds={}))
            require(ledger["project_id"] == project["project_id"],"Wrong project ledger")
            result = transition(root,project,ledger,action,request)
            atomic_json(root,name,ledger)
            return result
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, OSError) as exc:
        return {"blockers":[str(exc)]}
