// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {PayeeLock} from "../src/PayeeLock.sol";
import {SafeTransfer} from "../src/SafeTransfer.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

/// USD₮-style token whose transfer/transferFrom return nothing.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external { allowance[msg.sender][s] = a; }
    function transferFrom(address f, address t, uint256 a) external {
        require(allowance[f][msg.sender] >= a && balanceOf[f] >= a, "fail");
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[t] += a;
    }
}

contract PayeeLockTest is Test {
    PayeeLock lock;
    MockERC20 ngn;
    address payer = makeAddr("payerWallet");
    address payee = makeAddr("mum");
    address attacker = makeAddr("attacker");
    uint128 constant AMT = 20_000e6; // ₦20,000 (6 decimals)
    uint32 constant EVERY = 2 days;

    function setUp() public {
        vm.warp(1_800_000_000);
        lock = new PayeeLock();
        ngn = new MockERC20("Test Naira", "tNGN", 6);
        ngn.mint(payer, 1_000_000e6);
        vm.prank(payer);
        ngn.approve(address(lock), 3 * uint256(AMT)); // owner-set allowance = lifetime cap of 3 payments
    }

    function _create() internal returns (uint256 id) {
        vm.prank(payer);
        id = lock.createPact(payee, address(ngn), AMT, EVERY, uint64(block.timestamp + 30 days));
    }

    function test_payPaysFixedPayeeFixedAmount() public {
        uint256 id = _create();
        vm.prank(payer);
        lock.pay(id);
        assertEq(ngn.balanceOf(payee), AMT);
        PayeeLock.Pact memory p = lock.pact(id);
        assertEq(p.paymentsMade, 1);
        assertEq(p.lastPaidAt, block.timestamp);
    }

    function test_onlyPayerWalletCanTrigger() public {
        uint256 id = _create();
        vm.prank(attacker);
        vm.expectRevert(PayeeLock.NotPayer.selector);
        lock.pay(id);
    }

    function test_intervalEnforced() public {
        uint256 id = _create();
        vm.startPrank(payer);
        lock.pay(id);
        vm.expectRevert(abi.encodeWithSelector(PayeeLock.TooSoon.selector, block.timestamp + EVERY));
        lock.pay(id);
        vm.warp(block.timestamp + EVERY);
        lock.pay(id);
        vm.stopPrank();
        assertEq(ngn.balanceOf(payee), 2 * uint256(AMT));
    }

    function testFuzz_neverPaysTwiceInsideInterval(uint32 gap) public {
        uint256 id = _create();
        vm.startPrank(payer);
        lock.pay(id);
        vm.warp(block.timestamp + bound(gap, 0, EVERY - 1));
        vm.expectRevert();
        lock.pay(id);
        vm.stopPrank();
        assertEq(ngn.balanceOf(payee), AMT);
    }

    function test_expiryEnforced() public {
        uint256 id = _create();
        vm.warp(block.timestamp + 30 days);
        vm.prank(payer);
        vm.expectRevert(PayeeLock.PactInactive.selector);
        lock.pay(id);
        assertFalse(lock.isPayableNow(id));
    }

    function test_cancelIsFinalAndPayerOnly() public {
        uint256 id = _create();
        vm.prank(attacker);
        vm.expectRevert(PayeeLock.NotPayer.selector);
        lock.cancelPact(id);
        vm.prank(payer);
        lock.cancelPact(id);
        vm.prank(payer);
        vm.expectRevert(PayeeLock.PactInactive.selector);
        lock.pay(id);
    }

    function test_allowanceIsLifetimeCap() public {
        uint256 id = _create();
        vm.startPrank(payer);
        for (uint256 i; i < 3; i++) {
            lock.pay(id);
            vm.warp(block.timestamp + EVERY);
        }
        vm.expectRevert(SafeTransfer.TransferFailed.selector);
        lock.pay(id); // 4th payment exceeds the owner-set allowance
        vm.stopPrank();
        assertEq(ngn.balanceOf(payee), 3 * uint256(AMT));
    }

    function test_rejectsBadPacts() public {
        vm.startPrank(payer);
        vm.expectRevert(PayeeLock.InvalidPact.selector);
        lock.createPact(address(0), address(ngn), AMT, EVERY, uint64(block.timestamp + 1 days));
        vm.expectRevert(PayeeLock.InvalidPact.selector);
        lock.createPact(payer, address(ngn), AMT, EVERY, uint64(block.timestamp + 1 days));
        vm.expectRevert(PayeeLock.InvalidPact.selector);
        lock.createPact(payee, address(ngn), 0, EVERY, uint64(block.timestamp + 1 days));
        vm.expectRevert(PayeeLock.InvalidPact.selector);
        lock.createPact(payee, address(ngn), AMT, 0, uint64(block.timestamp + 1 days));
        vm.expectRevert(PayeeLock.InvalidPact.selector);
        lock.createPact(payee, address(ngn), AMT, EVERY, uint64(block.timestamp));
        vm.expectRevert(PayeeLock.InvalidPact.selector);
        lock.createPact(payee, makeAddr("notAToken"), AMT, EVERY, uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function test_unknownPactReverts() public {
        vm.expectRevert(PayeeLock.InvalidPact.selector);
        lock.pay(7);
    }

    function test_worksWithNoReturnTokens() public {
        NoReturnToken usdtLike = new NoReturnToken();
        usdtLike.mint(payer, 100e6);
        vm.startPrank(payer);
        usdtLike.approve(address(lock), 100e6);
        uint256 id = lock.createPact(payee, address(usdtLike), 10e6, EVERY, uint64(block.timestamp + 1 days));
        lock.pay(id);
        vm.stopPrank();
        assertEq(usdtLike.balanceOf(payee), 10e6);
    }

    function test_pactsAreIndependentPerPayer() public {
        uint256 id = _create();
        address otherPayer = makeAddr("otherPayer");
        vm.prank(otherPayer);
        vm.expectRevert(PayeeLock.NotPayer.selector);
        lock.pay(id);
    }
}
