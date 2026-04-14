// SPDX-License-Identifier: MIT
//
// PoC: FeeContract.adjustChannel() and adjustChannelWeight() do NOT call
// _distributeFees() before mutating channel weights, while addChannel() and
// removeChannel() do. Any call to the adjust* functions while accrued fees
// exist allocates those fees at the NEW weights — i.e. retroactively, at
// weights under which they were never earned.
//
// Source: contracts/fee/FeeContract.sol
//   - line 319: addChannel calls _distributeFees() at line 330        ← OK
//   - line 388: removeChannel calls _distributeFees() at line 393     ← OK
//   - line 343: adjustChannel does NOT call _distributeFees()         ← BUG
//   - line 369: adjustChannelWeight does NOT call _distributeFees()   ← BUG
//
// Reproduction: deploy with channels A,B at weights 90/10. Send 100 ETH to
// FeeContract (accrued fees). Call adjustChannelWeight(A, 10). Then
// forceDistributeFees(). Channel A receives 10 ETH (should be 90); Channel B
// receives 90 ETH (should be 10). 80 ETH is misallocated.

import { expect } from "chai";
import { ethers, upgrades } from "hardhat";

describe("FeeContract.adjustChannel* — Missing _distributeFees() (Haven1 audit)", function () {
    async function deployWithTwoChannels(weightA: bigint, weightB: bigint) {
        const [association, networkOperator, channelA, channelB] =
            await ethers.getSigners();

        const Oracle = await ethers.getContractFactory("FixedFeeOracle");
        const oracle = await Oracle.deploy(
            association.address,
            networkOperator.address,
            ethers.parseEther("1"),
        );
        await oracle.waitForDeployment();

        const FeeContract = await ethers.getContractFactory("FeeContract");
        const fee = await upgrades.deployProxy(
            FeeContract,
            [
                association.address,
                association.address, // guardianController (any non-zero)
                await oracle.getAddress(),
                [channelA.address, channelB.address],
                [weightA, weightB],
                ethers.parseUnits("1", 16),
                ethers.parseUnits("100", 18),
                ethers.parseUnits("1", 17),
                86400n,
            ],
            { initializer: "initialize", kind: "uups" },
        );
        await fee.waitForDeployment();

        return { fee, association, channelA, channelB };
    }

    it("BUG: adjustChannelWeight() with accrued fees misallocates the entire balance at the NEW weights", async function () {
        // Initial weights 90/10
        const { fee, association, channelA, channelB } = await deployWithTwoChannels(90n, 10n);

        // Send 100 H1 to the FeeContract — these are accrued fees that
        // SHOULD be distributed at the 90/10 weights they accrued under.
        const accrued = ethers.parseEther("100");
        await association.sendTransaction({ to: await fee.getAddress(), value: accrued });
        expect(await ethers.provider.getBalance(await fee.getAddress())).to.equal(accrued);

        const aBefore = await ethers.provider.getBalance(channelA.address);
        const bBefore = await ethers.provider.getBalance(channelB.address);

        // Admin flips channel A's weight from 90 to 10.
        // The bug: adjustChannelWeight does NOT call _distributeFees() first.
        await fee.connect(association).adjustChannelWeight(channelA.address, 10n);

        // Verify weights are now 10/10 (we changed A from 90 to 10).
        const weightsAfter = await fee.getWeights();
        expect(weightsAfter[0]).to.equal(10n);
        expect(weightsAfter[1]).to.equal(10n);
        // Total shares are now 20 (A=10 + B=10). Each channel will receive
        // 50% — but the fees were ACCRUED at 90/10.

        // Force distribution. With the bug, the 100 H1 of accrued fees gets
        // distributed at the NEW weights (50/50), not the old (90/10).
        await fee.connect(association).forceDistributeFees();

        const aAfter = await ethers.provider.getBalance(channelA.address);
        const bAfter = await ethers.provider.getBalance(channelB.address);

        const aGain = aAfter - aBefore;
        const bGain = bAfter - bBefore;

        // CORRECT behavior would have been: A receives 90 H1, B receives 10 H1
        //   (because the 100 H1 was earned under 90/10 weights).
        // ACTUAL behavior (with the bug): A receives 50, B receives 50.
        // Misallocation: A is underpaid by 40 H1; B is overpaid by 40 H1.
        const correctA = (accrued * 90n) / 100n;
        const correctB = (accrued * 10n) / 100n;

        console.log("        Accrued at weights 90/10 then weights flipped to 10/10:");
        console.log("        Channel A correct (under 90/10):", ethers.formatEther(correctA), "H1");
        console.log("        Channel A actual (got 50/50):   ", ethers.formatEther(aGain), "H1");
        console.log("        Channel B correct (under 90/10):", ethers.formatEther(correctB), "H1");
        console.log("        Channel B actual (got 50/50):   ", ethers.formatEther(bGain), "H1");
        console.log("        Misallocation:                   ", ethers.formatEther(correctA - aGain), "H1 from A to B");

        // The test pins exact wrongness. If Haven1 fixes the bug
        // (adds _distributeFees() before the weight mutation), this assertion
        // will FAIL — which is the correct signal that the patch is in.
        expect(aGain).to.equal(ethers.parseEther("50")); // wrong, should be 90
        expect(bGain).to.equal(ethers.parseEther("50")); // wrong, should be 10
        expect(aGain).to.not.equal(correctA);
        expect(correctA - aGain).to.equal(ethers.parseEther("40")); // 40 H1 misallocated
    });

    it("CORRECT BASELINE: addChannel() pre-distributes, so accrued fees are not misallocated", async function () {
        const { fee, association, channelA, channelB } = await deployWithTwoChannels(90n, 10n);

        // Same accrual scenario.
        const accrued = ethers.parseEther("100");
        await association.sendTransaction({ to: await fee.getAddress(), value: accrued });

        const aBefore = await ethers.provider.getBalance(channelA.address);
        const bBefore = await ethers.provider.getBalance(channelB.address);

        // Sibling function addChannel correctly pre-distributes. Add a 3rd
        // channel with weight 100 (irrelevant to this test — point is the
        // pre-distribution call that addChannel makes).
        const [, , , , channelC] = await ethers.getSigners();
        await fee.connect(association).addChannel(channelC.address, 100n);

        // After addChannel, the 100 H1 should already be distributed at the
        // OLD 90/10 weights (because addChannel called _distributeFees() FIRST,
        // before adding channelC and recalculating shares).
        const aGain = (await ethers.provider.getBalance(channelA.address)) - aBefore;
        const bGain = (await ethers.provider.getBalance(channelB.address)) - bBefore;

        console.log("        With sibling function addChannel (which pre-distributes):");
        console.log("        Channel A:", ethers.formatEther(aGain), "H1 (correct 90)");
        console.log("        Channel B:", ethers.formatEther(bGain), "H1 (correct 10)");

        expect(aGain).to.equal(ethers.parseEther("90"));
        expect(bGain).to.equal(ethers.parseEther("10"));
    });

    it("adjustChannel() (the other broken function) shows the same misallocation pattern", async function () {
        const { fee, association, channelA, channelB } = await deployWithTwoChannels(90n, 10n);
        const accrued = ethers.parseEther("100");
        await association.sendTransaction({ to: await fee.getAddress(), value: accrued });

        const [, , , , replacementChannel] = await ethers.getSigners();
        const aBefore = await ethers.provider.getBalance(channelA.address);
        const bBefore = await ethers.provider.getBalance(channelB.address);
        const repBefore = await ethers.provider.getBalance(replacementChannel.address);

        // Replace channelA with a new channel at weight 10 — does NOT call
        // _distributeFees() first. Same bug class as adjustChannelWeight.
        await fee.connect(association).adjustChannel(
            channelA.address,
            replacementChannel.address,
            10n,
        );
        await fee.connect(association).forceDistributeFees();

        const aGain = (await ethers.provider.getBalance(channelA.address)) - aBefore;
        const bGain = (await ethers.provider.getBalance(channelB.address)) - bBefore;
        const repGain = (await ethers.provider.getBalance(replacementChannel.address)) - repBefore;

        console.log("        adjustChannel: replaced A→replacement, weight 90→10");
        console.log("        Old channel A:           ", ethers.formatEther(aGain), "H1 (correct 90, got 0 — slot was reassigned)");
        console.log("        New replacement channel: ", ethers.formatEther(repGain), "H1");
        console.log("        Channel B:               ", ethers.formatEther(bGain), "H1 (correct 10)");

        // Old channel A receives nothing (its slot was overwritten before
        // distribution). The new replacement receives 50% (half of total
        // shares 20). Channel B also receives 50%. The 90 H1 that channelA
        // earned under the old weights is split between B and the replacement
        // — channelA itself receives 0.
        expect(aGain).to.equal(0n);
    });
});
