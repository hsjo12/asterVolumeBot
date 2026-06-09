import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import axios from "axios";
import { ethers } from "ethers";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

/*

필수 API 서명 및 공통 요청 함수 모음

*/

// ASTER V3 API 환경설정
const BASE_URL = "https://fapi.asterdex.com";
const USER = process.env.ASTER_USER_ADDRESS; // 실제 거래 지갑
const SIGNER = process.env.ASTER_SIGNER_ADDRESS; // 봇 주문 서명 지갑
const PRIVATE_KEY = process.env.ASTER_SIGNER_PRIVATE_KEY; // 봇 주문 서명 지갑 키

const wallet = new ethers.Wallet(PRIVATE_KEY);
const domain = {
  name: "AsterSignTransaction",
  version: "1",
  chainId: 1666,
  verifyingContract: "0x0000000000000000000000000000000000000000",
};
const types = { Message: [{ name: "msg", type: "string" }] };

// 논스 생성기 (timestamp 대신 사용)
let lastSec = 0;
let counter = 0;
function getNonce() {
  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec === lastSec) {
    counter++;
  } else {
    lastSec = nowSec;
    counter = 0;
  }
  return nowSec * 1000000 + counter;
}

// ASTER V3 API 공통 요청 함수 (서명 자동화)
export async function requestAsterV3(endpoint, method = "POST", params = {}) {
  const url = BASE_URL + endpoint;

  // 필수 파라미터 (바이낸스의 timestamp, recvWindow를 대체함)
  const requestParams = { ...params };
  requestParams.nonce = getNonce().toString();
  requestParams.user = USER;
  requestParams.signer = SIGNER;

  // 서명 생성
  const paramString = new URLSearchParams(requestParams).toString();
  const signature = await wallet.signTypedData(domain, types, {
    msg: paramString,
  });

  // 서명 포함된 최종 데이터
  requestParams.signature = signature;
  const requestData = new URLSearchParams(requestParams).toString();

  const headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    "User-Agent": "NodeApp/1.0",
  };

  if (method === "GET") {
    // GET 요청은 쿼리 스트링으로 전달
    const res = await axios.get(`${url}?${requestData}`, { headers });
    return res.data;
  } else if (method === "POST") {
    const res = await axios.post(url, requestData, { headers });
    return res.data;
  } else if (method === "DELETE") {
    const res = await axios.delete(url, { data: requestData, headers });
    return res.data;
  } else if (method === "PUT") {
    const res = await axios.put(url, requestData, { headers });
    return res.data;
  }
}
