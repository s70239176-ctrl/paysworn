// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {MockReactor} from "../src/mocks/MockReactor.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract MockReactorTest is Test {
    MockReactor reactor;
    MockERC20 usd;
    MockERC20 ngn;
    uint256 makerKey = 0xA11CE;
    address maker;
    address taker = makeAddr("takerWallet");

    function setUp() public {
        maker = vm.addr(makerKey);
        reactor = new MockReactor(maker);
        usd = new MockERC20("Test Dollar", "tUSD", 6);
        ngn = new MockERC20("Test Naira", "tNGN", 6);
        usd.mint(taker, 100e6);
        ngn.mint(address(reactor), 1_000_000e6); // maker inventory
        vm.prank(taker);
        usd.approve(address(reactor), 10e6); // owner-set bounded allowance
    }

    function _quote(uint256 nonce) internal view returns (MockReactor.Quote memory q, bytes memory sig) {
        q = MockReactor.Quote(taker, address(usd), address(ngn), 1e6, 1_438e6, block.timestamp + 60, nonce);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(makerKey, reactor.quoteDigest(q));
        sig = abi.encodePacked(r, s, v);
    }

    function test_fillSwapsAtSignedPrice() public {
        (MockReactor.Quote memory q, bytes memory sig) = _quote(1);
        vm.prank(taker);
        reactor.fill(q, sig);
        assertEq(ngn.balanceOf(taker), 1_438e6);
        assertEq(usd.balanceOf(maker), 1e6);
    }

    function test_quoteBoundToTaker() public {
        (MockReactor.Quote memory q, bytes memory sig) = _quote(1);
        vm.prank(makeAddr("someoneElse"));
        vm.expectRevert(MockReactor.NotTaker.selector);
        reactor.fill(q, sig);
    }

    function test_expiredQuoteRejected() public {
        (MockReactor.Quote memory q, bytes memory sig) = _quote(1);
        vm.warp(block.timestamp + 61);
        vm.prank(taker);
        vm.expectRevert(MockReactor.Expired.selector);
        reactor.fill(q, sig);
    }

    function test_nonceSingleUse() public {
        (MockReactor.Quote memory q, bytes memory sig) = _quote(1);
        vm.startPrank(taker);
        reactor.fill(q, sig);
        vm.expectRevert(MockReactor.NonceUsed.selector);
        reactor.fill(q, sig);
        vm.stopPrank();
    }

    function test_tamperedQuoteRejected() public {
        (MockReactor.Quote memory q, bytes memory sig) = _quote(1);
        q.amountOut = 5_000e6; // taker tries to improve the maker's price
        vm.prank(taker);
        vm.expectRevert(MockReactor.BadSignature.selector);
        reactor.fill(q, sig);
    }

    function test_allowanceBoundsTotalConversion() public {
        vm.startPrank(taker);
        for (uint256 i = 1; i <= 10; i++) {
            (MockReactor.Quote memory q, bytes memory sig) = _quote(i);
            reactor.fill(q, sig);
        }
        (MockReactor.Quote memory q11, bytes memory sig11) = _quote(11);
        vm.expectRevert();
        reactor.fill(q11, sig11); // 11th dollar exceeds the owner-set allowance
        vm.stopPrank();
    }
}
