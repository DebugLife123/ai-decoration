"""Scoped simulation of the ten-item workflow through the installed CLI contract."""
import json
import unittest

from PIL import Image
import test_production_cli as baseline


class MainlineTests(unittest.TestCase):
    def setUp(self):
        self.flow = baseline.ProductionCLI()
        self.flow.setUp()
        self.addCleanup(self.flow.doCleanups)

    def edit_sources(self, fn):
        f=self.flow
        base=f.root/"references/recognition"
        pred=json.loads((base/"prediction.json").read_text())
        ans=json.loads((base/"answers.json").read_text())
        fn(pred,ans)
        (base/"prediction.json").write_text(json.dumps(pred))
        (base/"answers.json").write_text(json.dumps(ans))
        f.refresh()

    def test_01_missing_fixed_furniture_blocks(self):
        self.edit_sources(lambda p,a:a["whole_house"]["rooms"]["r1"].pop("fixed"))
        self.assertIn("fixed",str(self.flow.action("begin")))

    def test_02_adjacent_window_is_not_access(self):
        def change(pred,ans):
            pred["objects"].append(dict(id="balcony_window",kind="window",xy=[.2,.1],page=1,wall_id="w1",sides=["r1","outside"],evidence="窗而非阳台推拉门"))
            ans["inventory_review"]["expected"]["window"]=["balcony_window"]
            ans["whole_house"]["members"]["balcony_window"]=["r1","outside"]
            ans["whole_house"]["rooms"]["r1"]["route"]=["balcony_window"]
        self.edit_sources(change)
        self.assertIn("通口",str(self.flow.action("begin")))

    def test_03_unverifiable_layout_holds_before_call(self):
        self.edit_sources(lambda p,a:a["whole_house"]["constraints"]["entry floor"].update(status="unverifiable"))
        self.assertIn("须先核实",str(self.flow.action("begin")))
        self.assertIn("blockers",self.flow.action("preview"))

    def test_04_rooms_share_master_and_require_bird(self):
        f=self.flow
        brief=f.action("brief")
        room=f.action("brief",view="room:Living")
        for k in ("object:a1","area:r1","constraint:entry floor"):
            self.assertEqual(brief["layout_checks"][k],room["layout_checks"][k])
        self.assertIn("blockers",f.action("begin",view="room:Living"))

    def test_05_06_structure_before_style(self):
        f=self.flow
        prompt=f.action("brief")["prompt"]
        self.assertLess(prompt.index("CT02"),prompt.index("材质、色彩、灯光和软装"))
        self.assertIn("依次经 ['a1'] 进入",prompt)
        self.assertIn(f.plan["views"]["birdseye"]["camera"],prompt)

    def test_07_real_failed_edit_wording_rejected(self):
        f=self.flow
        brief=f.action("brief")
        wrong=brief["prompt"].replace("CT02 300×300 拼花砖","门内浅木地板")
        for bad in (wrong,brief["prompt"]+"\n增设走廊入口",brief["prompt"].replace("object:w1","")):
            self.assertIn("blockers",f.action("begin",prompt=bad))
        ticket=f.action("begin",prompt=brief["prompt"])
        self.assertEqual(ticket["round"],1)
        req=f.make_candidate_request("birdseye",3,ticket=ticket)
        self.assertIn("blockers",f.action("review",**dict(req,actual_prompt=wrong)))

    def test_08_incomplete_review_or_missing_location_holds(self):
        f=self.flow
        req=f.make_candidate_request("birdseye",3)
        req["layout_results"].pop("area:r1")
        self.assertIn("blockers",f.action("review",**req))
        req["layout_results"]["area:r1"]=dict(result="fail",observed="错误")
        self.assertIn("blockers",f.action("review",**req))
        self.assertIn("blockers",f.action("preview"))

    def test_09_consolidation_and_protected_pixel_repair(self):
        f=self.flow
        req=f.make_candidate_request("birdseye",3)
        for k in ("area:r1","constraint:entry floor"):
            req["layout_results"][k]=dict(result="fail",observed="局部偏差",box=[0,0,.2,.2])
        self.assertEqual(len(f.action("review",**req)["differences"]),2)
        ticket=f.action("begin")
        self.assertEqual(ticket["prompt"].count("实际 局部偏差"),2)
        second=f.make_candidate_request("birdseye",4,ticket=ticket)
        rejected=f.action("review",**second)
        self.assertIn("protected",rejected["differences"])
        self.assertIn("blockers",f.action("preview"))
        third=f.action("begin")
        self.assertEqual(third["protection"]["protect_hash"],req["sha256"])
        fixed=f.make_candidate_request("birdseye",5,ticket=third)
        with Image.open(f.root/req["file"]) as im:
            im=im.convert("RGB")
            im.putpixel((1,1),(55,55,55))
            im.save(f.root/fixed["file"])
        fixed["sha256"]=f.tool.digest_file(f.root/fixed["file"])
        self.assertEqual(f.action("review",**fixed)["status"],"passed")

    def test_10_fourth_failure_returns_differences(self):
        f=self.flow
        for n in range(4):
            req=f.make_candidate_request("birdseye",n+1)
            req["layout_results"]["area:r1"]=dict(result="fail",observed="入口方向错",box=[.2,.2,.55,.55])
            result=f.action("review",**req)
        self.assertEqual(result["status"],"QA_REVIEW_REQUIRED")
        self.assertEqual(result["differences"]["area:r1"]["observed"],"入口方向错")
        self.assertIn("blockers",f.action("begin",max_rounds=5))
        self.assertIn("blockers",f.action("pack"))

    def test_builtin_host_needs_existing_privacy_evidence_and_no_charge(self):
        f=self.flow
        path=f.root/"state/private-channel.json"
        channel=json.loads(path.read_text())
        channel.update(execution="builtin_gpt",extra_charge=True)
        path.write_text(json.dumps(channel))
        self.assertIn("blockers",f.action("begin"))
        channel["extra_charge"]=False
        channel["hidden"]["chat"]["sha256"]="0"*64
        path.write_text(json.dumps(channel))
        self.assertIn("blockers",f.action("begin"))
        channel["hidden"]["chat"]["sha256"]=f.tool.digest_file(f.root/"evidence/review.txt")
        path.write_text(json.dumps(channel))
        self.assertTrue(f.action("begin")["dispatch"])

    def test_format_correction_can_recover_wrong_size(self):
        f=self.flow
        f.confirm_format({"birdseye":{"pixels":[128,128]}})
        bad,_=f.candidate("birdseye",3,size=(160,128))
        self.assertEqual(bad["status"],"failed")
        good,_=f.candidate("birdseye",4,size=(128,128))
        self.assertEqual(good["status"],"passed")
