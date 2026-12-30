// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// TEST DOUBLE ONLY — labelled mock of Flap's Portal for local forge tests.
// The real Portal path (newLauncher -> contribute -> launchTaxTokenV2 -> reserve
// distribution -> claim) was proven on real BSC Testnet in the spike; see
// docs/design-decisions.md. This mock mimics only the surface AliasPad calls:
// SALT_LOCK_FEE, lockSalt, newLauncher (forwarding), launchTaxTokenV2
// (reserve approval + initializeDistribution callback).
import {IPortalTypes} from "src/flap/IPortal.sol";
import {Distribution} from "src/flap/Distribution.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {ILauncherFactory, LauncherRecord} from "src/flap/ILauncher.sol";

contract MockToken {
    string public name = "AliasPad Test";
    string public symbol = "ATEST";
    uint8 public decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(address to, uint256 supply) {
        totalSupply = supply;
        balanceOf[to] = supply;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "bal");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "bal");
        require(allowance[from][msg.sender] >= amount, "allow");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract MockPortal {
    uint256 public constant SALT_LOCK_FEE = 0.005 ether;
    mapping(bytes32 => address) public saltLocker;
    mapping(address => address) public launcherFactoryOf;
    address public lastToken;
    uint256 public lastPoolQuote;
    uint256 public lastPoolToken;
    address public lastLauncher;

    function lockSalt(bytes32 salt, uint8) external payable {
        require(msg.value == SALT_LOCK_FEE, "fee");
        require(saltLocker[salt] == address(0), "locked");
        saltLocker[salt] = msg.sender;
    }

    function newLauncher(address factory, bytes calldata data) external payable returns (address launcher) {
        launcher = ILauncherFactory(factory).newLauncher{value: msg.value}(msg.sender, data);
        launcherFactoryOf[launcher] = factory;
    }

    function getLauncher(address launcher) external view returns (LauncherRecord memory) {
        return LauncherRecord({launcherFactory: launcherFactoryOf[launcher]});
    }

    function launchTaxTokenV2(
        IPortalTypes.CreateTaxTokenParams calldata p,
        Distribution calldata dist,
        IPortalTypes.CreatorBuyParams calldata
    ) external payable returns (address token, address pool) {
        require(saltLocker[p.salt] == msg.sender, "salt locker");
        require(msg.value == p.poolQuote, "poolQuote value");
        require(p.poolToken + dist.amount == p.totalSupply, "supply split");
        lastLauncher = msg.sender;
        lastPoolQuote = p.poolQuote;
        lastPoolToken = p.poolToken;
        MockToken t = new MockToken(address(this), p.totalSupply);
        token = address(t);
        lastToken = token;
        pool = address(0x9001);
        // Reserve distribution: approve launcher, callback pulls it (real Portal semantics).
        t.approve(dist.strategy, dist.amount);
        IStrategy(dist.strategy).initializeDistribution(token, dist.amount, dist.configData, bytes32(0));
        require(t.allowance(address(this), dist.strategy) == 0, "allowance not fully used");
    }

    receive() external payable {}
}
