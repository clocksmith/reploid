var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn2, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn2 && (res = (0, fn2[__getOwnPropNames(fn2)[0]])(fn2 = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// shared/vendor/reploid/artifacts/vendor/ed25519.js
var ed25519_exports = {};
__export(ed25519_exports, {
  verifyEd25519: () => hr
});
function rt(t2) {
  return t2 instanceof Uint8Array || ArrayBuffer.isView(t2) && t2.constructor.name === "Uint8Array";
}
function Ot(t2) {
  if (!Number.isSafeInteger(t2) || t2 < 0) throw new Error("positive integer expected, got " + t2);
}
function Z(t2, ...e) {
  if (!rt(t2)) throw new Error("Uint8Array expected");
  if (e.length > 0 && !e.includes(t2.length)) throw new Error("Uint8Array expected of length " + e + ", got length=" + t2.length);
}
function qt(t2, e = true) {
  if (t2.destroyed) throw new Error("Hash instance has been destroyed");
  if (e && t2.finished) throw new Error("Hash#digest() has already been called");
}
function ie(t2, e) {
  Z(t2);
  let n = e.outputLen;
  if (t2.length < n) throw new Error("digestInto() expects output buffer of length at least " + n);
}
function lt(...t2) {
  for (let e = 0; e < t2.length; e++) t2[e].fill(0);
}
function Bt(t2) {
  return new DataView(t2.buffer, t2.byteOffset, t2.byteLength);
}
function ot(t2) {
  if (Z(t2), ce) return t2.toHex();
  let e = "";
  for (let n = 0; n < t2.length; n++) e += Fe[t2[n]];
  return e;
}
function se(t2) {
  if (t2 >= X._0 && t2 <= X._9) return t2 - X._0;
  if (t2 >= X.A && t2 <= X.F) return t2 - (X.A - 10);
  if (t2 >= X.a && t2 <= X.f) return t2 - (X.a - 10);
}
function Et(t2) {
  if (typeof t2 != "string") throw new Error("hex string expected, got " + typeof t2);
  if (ce) return Uint8Array.fromHex(t2);
  let e = t2.length, n = e / 2;
  if (e % 2) throw new Error("hex string expected, got unpadded hex of length " + e);
  let r = new Uint8Array(n);
  for (let o = 0, s = 0; o < n; o++, s += 2) {
    let c = se(t2.charCodeAt(s)), a = se(t2.charCodeAt(s + 1));
    if (c === void 0 || a === void 0) {
      let i = t2[s] + t2[s + 1];
      throw new Error('hex string expected, got non-hex character "' + i + '" at index ' + s);
    }
    r[o] = c * 16 + a;
  }
  return r;
}
function Nt(t2) {
  if (typeof t2 != "string") throw new Error("string expected");
  return new Uint8Array(new TextEncoder().encode(t2));
}
function Ct(t2) {
  return typeof t2 == "string" && (t2 = Nt(t2)), Z(t2), t2;
}
function ft(...t2) {
  let e = 0;
  for (let r = 0; r < t2.length; r++) {
    let o = t2[r];
    Z(o), e += o.length;
  }
  let n = new Uint8Array(e);
  for (let r = 0, o = 0; r < t2.length; r++) {
    let s = t2[r];
    n.set(s, o), o += s.length;
  }
  return n;
}
function fe(t2) {
  let e = (r) => t2().update(Ct(r)).digest(), n = t2();
  return e.outputLen = n.outputLen, e.blockLen = n.blockLen, e.create = () => t2(), e;
}
function Mt(t2 = 32) {
  if (nt && typeof nt.getRandomValues == "function") return nt.getRandomValues(new Uint8Array(t2));
  if (nt && typeof nt.randomBytes == "function") return Uint8Array.from(nt.randomBytes(t2));
  throw new Error("crypto.getRandomValues must be defined");
}
function ze(t2, e, n, r) {
  if (typeof t2.setBigUint64 == "function") return t2.setBigUint64(e, n, r);
  let o = BigInt(32), s = BigInt(4294967295), c = Number(n >> o & s), a = Number(n & s), i = r ? 4 : 0, u = r ? 0 : 4;
  t2.setUint32(e + i, c, r), t2.setUint32(e + u, a, r);
}
function Ke(t2, e = false) {
  return e ? { h: Number(t2 & St), l: Number(t2 >> ae & St) } : { h: Number(t2 >> ae & St) | 0, l: Number(t2 & St) | 0 };
}
function ue(t2, e = false) {
  let n = t2.length, r = new Uint32Array(n), o = new Uint32Array(n);
  for (let s = 0; s < n; s++) {
    let { h: c, l: a } = Ke(t2[s], e);
    [r[s], o[s]] = [c, a];
  }
  return [r, o];
}
function G(t2, e, n, r) {
  let o = (e >>> 0) + (r >>> 0);
  return { h: t2 + n + (o / 2 ** 32 | 0) | 0, l: o | 0 };
}
function At(t2, e = "") {
  if (typeof t2 != "boolean") {
    let n = e && `"${e}"`;
    throw new Error(n + "expected boolean, got type=" + typeof t2);
  }
  return t2;
}
function xt(t2, e, n = "") {
  let r = rt(t2), o = t2?.length, s = e !== void 0;
  if (!r || s && o !== e) {
    let c = n && `"${n}" `, a = s ? ` of length ${e}` : "", i = r ? `length=${o}` : `type=${typeof t2}`;
    throw new Error(c + "expected Uint8Array" + a + ", got " + i);
  }
  return t2;
}
function ye(t2) {
  if (typeof t2 != "string") throw new Error("hex string expected, got " + typeof t2);
  return t2 === "" ? jt : BigInt("0x" + t2);
}
function we(t2) {
  return ye(ot(t2));
}
function Q(t2) {
  return Z(t2), ye(ot(Uint8Array.from(t2).reverse()));
}
function Xt(t2, e) {
  return Et(t2.toString(16).padStart(e * 2, "0"));
}
function Be(t2, e) {
  return Xt(t2, e).reverse();
}
function D(t2, e, n) {
  let r;
  if (typeof e == "string") try {
    r = Et(e);
  } catch (s) {
    throw new Error(t2 + " must be hex string or Uint8Array, cause: " + s);
  }
  else if (rt(e)) r = Uint8Array.from(e);
  else throw new Error(t2 + " must be hex string or Uint8Array");
  let o = r.length;
  if (typeof n == "number" && o !== n) throw new Error(t2 + " of length " + n + " expected, got " + o);
  return r;
}
function Ee(t2, e) {
  if (t2.length !== e.length) return false;
  let n = 0;
  for (let r = 0; r < t2.length; r++) n |= t2[r] ^ e[r];
  return n === 0;
}
function Yt(t2) {
  return Uint8Array.from(t2);
}
function Qe(t2, e, n) {
  return Vt(t2) && Vt(e) && Vt(n) && e <= t2 && t2 < n;
}
function kt(t2, e, n, r) {
  if (!Qe(e, n, r)) throw new Error("expected valid " + t2 + ": " + n + " <= n < " + r + ", got " + e);
}
function _e(t2) {
  let e;
  for (e = 0; t2 > jt; t2 >>= Gt, e += 1) ;
  return e;
}
function bt(t2, e, n = {}) {
  if (!t2 || typeof t2 != "object") throw new Error("expected valid options object");
  function r(o, s, c) {
    let a = t2[o];
    if (c && a === void 0) return;
    let i = typeof a;
    if (i !== s || a === null) throw new Error(`param "${o}" is invalid: expected ${s}, got ${i}`);
  }
  Object.entries(e).forEach(([o, s]) => r(o, s, false)), Object.entries(n).forEach(([o, s]) => r(o, s, true));
}
function zt(t2) {
  let e = /* @__PURE__ */ new WeakMap();
  return (n, ...r) => {
    let o = e.get(n);
    if (o !== void 0) return o;
    let s = t2(n, ...r);
    return e.set(n, s), s;
  };
}
function U(t2, e) {
  let n = t2 % e;
  return n >= M ? n : e + n;
}
function V(t2, e, n) {
  let r = t2;
  for (; e-- > M; ) r *= r, r %= n;
  return r;
}
function Se(t2, e) {
  if (t2 === M) throw new Error("invert: expected non-zero number");
  if (e <= M) throw new Error("invert: expected positive modulus, got " + e);
  let n = U(t2, e), r = e, o = M, s = C, c = C, a = M;
  for (; n !== M; ) {
    let u = r / n, p = r % n, h = o - c * u, f = s - a * u;
    r = n, n = p, o = c, s = a, c = h, a = f;
  }
  if (r !== C) throw new Error("invert: does not exist");
  return U(o, e);
}
function Kt(t2, e, n) {
  if (!t2.eql(t2.sqr(e), n)) throw new Error("Cannot find square root");
}
function Ue(t2, e) {
  let n = (t2.ORDER + C) / Ie, r = t2.pow(e, n);
  return Kt(t2, r, e), r;
}
function en(t2, e) {
  let n = (t2.ORDER - Te) / Le, r = t2.mul(e, ct), o = t2.pow(r, n), s = t2.mul(e, o), c = t2.mul(t2.mul(s, ct), o), a = t2.mul(s, t2.sub(c, t2.ONE));
  return Kt(t2, a, e), a;
}
function nn(t2) {
  let e = k(t2), n = Oe(t2), r = n(e, e.neg(e.ONE)), o = n(e, r), s = n(e, e.neg(r)), c = (t2 + Je) / He;
  return (a, i) => {
    let u = a.pow(i, c), p = a.mul(u, r), h = a.mul(u, o), f = a.mul(u, s), g = a.eql(a.sqr(p), i), d = a.eql(a.sqr(h), i);
    u = a.cmov(u, p, g), p = a.cmov(f, h, d);
    let m = a.eql(a.sqr(p), i), B = a.cmov(u, p, m);
    return Kt(a, B, i), B;
  };
}
function Oe(t2) {
  if (t2 < ve) throw new Error("sqrt is not defined for small field");
  let e = t2 - C, n = 0;
  for (; e % ct === M; ) e /= ct, n++;
  let r = ct, o = k(t2);
  for (; Ae(o, r) === 1; ) if (r++ > 1e3) throw new Error("Cannot find square root: probably non-prime P");
  if (n === 1) return Ue;
  let s = o.pow(r, e), c = (e + C) / ct;
  return function(i, u) {
    if (i.is0(u)) return u;
    if (Ae(i, u) !== 1) throw new Error("Cannot find square root");
    let p = n, h = i.mul(i.ONE, s), f = i.pow(u, e), g = i.pow(u, c);
    for (; !i.eql(f, i.ONE); ) {
      if (i.is0(f)) return i.ZERO;
      let d = 1, m = i.sqr(f);
      for (; !i.eql(m, i.ONE); ) if (d++, m = i.sqr(m), d === p) throw new Error("Cannot find square root");
      let B = C << BigInt(p - d - 1), l = i.pow(h, B);
      p = d, h = i.sqr(l), f = i.mul(f, h), g = i.mul(g, l);
    }
    return g;
  };
}
function rn(t2) {
  return t2 % Ie === ve ? Ue : t2 % Le === Te ? en : t2 % He === tn ? nn(t2) : Oe(t2);
}
function qe(t2) {
  let e = { ORDER: "bigint", MASK: "bigint", BYTES: "number", BITS: "number" }, n = on.reduce((r, o) => (r[o] = "function", r), e);
  return bt(t2, n), t2;
}
function sn(t2, e, n) {
  if (n < M) throw new Error("invalid exponent, negatives unsupported");
  if (n === M) return t2.ONE;
  if (n === C) return e;
  let r = t2.ONE, o = e;
  for (; n > M; ) n & C && (r = t2.mul(r, o)), o = t2.sqr(o), n >>= C;
  return r;
}
function vt(t2, e, n = false) {
  let r = new Array(e.length).fill(n ? t2.ZERO : void 0), o = e.reduce((c, a, i) => t2.is0(a) ? c : (r[i] = c, t2.mul(c, a)), t2.ONE), s = t2.inv(o);
  return e.reduceRight((c, a, i) => t2.is0(a) ? c : (r[i] = t2.mul(c, r[i]), t2.mul(c, a)), s), r;
}
function Ae(t2, e) {
  let n = (t2.ORDER - C) / ct, r = t2.pow(e, n), o = t2.eql(r, t2.ONE), s = t2.eql(r, t2.ZERO), c = t2.eql(r, t2.neg(t2.ONE));
  if (!o && !s && !c) throw new Error("invalid Legendre symbol result");
  return o ? 1 : s ? 0 : -1;
}
function Ne(t2, e) {
  e !== void 0 && Ot(e);
  let n = e !== void 0 ? e : t2.toString(2).length, r = Math.ceil(n / 8);
  return { nBitLength: n, nByteLength: r };
}
function k(t2, e, n = false, r = {}) {
  if (t2 <= M) throw new Error("invalid field: expected ORDER > 0, got " + t2);
  let o, s, c = false, a;
  if (typeof e == "object" && e != null) {
    if (r.sqrt || n) throw new Error("cannot specify opts in two arguments");
    let f = e;
    f.BITS && (o = f.BITS), f.sqrt && (s = f.sqrt), typeof f.isLE == "boolean" && (n = f.isLE), typeof f.modFromBytes == "boolean" && (c = f.modFromBytes), a = f.allowedLengths;
  } else typeof e == "number" && (o = e), r.sqrt && (s = r.sqrt);
  let { nBitLength: i, nByteLength: u } = Ne(t2, o);
  if (u > 2048) throw new Error("invalid field: expected ORDER of <= 2048 bytes");
  let p, h = Object.freeze({ ORDER: t2, isLE: n, BITS: i, BYTES: u, MASK: pt(i), ZERO: M, ONE: C, allowedLengths: a, create: (f) => U(f, t2), isValid: (f) => {
    if (typeof f != "bigint") throw new Error("invalid field element: expected bigint, got " + typeof f);
    return M <= f && f < t2;
  }, is0: (f) => f === M, isValidNot0: (f) => !h.is0(f) && h.isValid(f), isOdd: (f) => (f & C) === C, neg: (f) => U(-f, t2), eql: (f, g) => f === g, sqr: (f) => U(f * f, t2), add: (f, g) => U(f + g, t2), sub: (f, g) => U(f - g, t2), mul: (f, g) => U(f * g, t2), pow: (f, g) => sn(h, f, g), div: (f, g) => U(f * Se(g, t2), t2), sqrN: (f) => f * f, addN: (f, g) => f + g, subN: (f, g) => f - g, mulN: (f, g) => f * g, inv: (f) => Se(f, t2), sqrt: s || ((f) => (p || (p = rn(t2)), p(h, f))), toBytes: (f) => n ? Be(f, u) : Xt(f, u), fromBytes: (f, g = true) => {
    if (a) {
      if (!a.includes(f.length) || f.length > u) throw new Error("Field.fromBytes: expected " + a + " bytes, got " + f.length);
      let m = new Uint8Array(u);
      m.set(f, n ? 0 : m.length - f.length), f = m;
    }
    if (f.length !== u) throw new Error("Field.fromBytes: expected " + u + " bytes, got " + f.length);
    let d = n ? Q(f) : we(f);
    if (c && (d = U(d, t2)), !g && !h.isValid(d)) throw new Error("invalid field element: outside of range 0..ORDER");
    return d;
  }, invertBatch: (f) => vt(h, f), cmov: (f, g, d) => d ? g : f });
  return Object.freeze(h);
}
function Ce(t2, e) {
  let n = e.negate();
  return t2 ? n : e;
}
function gt(t2, e) {
  let n = vt(t2.Fp, e.map((r) => r.Z));
  return e.map((r, o) => t2.fromAffine(r.toAffine(n[o])));
}
function Ze(t2, e) {
  if (!Number.isSafeInteger(t2) || t2 <= 0 || t2 > e) throw new Error("invalid window size, expected [1.." + e + "], got W=" + t2);
}
function Wt(t2, e) {
  Ze(t2, e);
  let n = Math.ceil(e / t2) + 1, r = 2 ** (t2 - 1), o = 2 ** t2, s = pt(t2), c = BigInt(t2);
  return { windows: n, windowSize: r, mask: s, maxNumber: o, shiftBy: c };
}
function Me(t2, e, n) {
  let { windowSize: r, mask: o, maxNumber: s, shiftBy: c } = n, a = Number(t2 & o), i = t2 >> c;
  a > r && (a -= s, i += Qt);
  let u = e * r, p = u + Math.abs(a) - 1, h = a === 0, f = a < 0, g = e % 2 !== 0;
  return { nextN: i, offset: p, isZero: h, isNeg: f, isNegF: g, offsetF: u };
}
function cn(t2, e) {
  if (!Array.isArray(t2)) throw new Error("array expected");
  t2.forEach((n, r) => {
    if (!(n instanceof e)) throw new Error("invalid point at index " + r);
  });
}
function fn(t2, e) {
  if (!Array.isArray(t2)) throw new Error("array of scalars expected");
  t2.forEach((n, r) => {
    if (!e.isValid(n)) throw new Error("invalid scalar at index " + r);
  });
}
function Pt(t2) {
  return Ve.get(t2) || 1;
}
function Re(t2) {
  if (t2 !== It) throw new Error("invalid wNAF");
}
function Lt(t2, e, n, r) {
  cn(n, t2), fn(r, e);
  let o = n.length, s = r.length;
  if (o !== s) throw new Error("arrays of points and scalars must have equal length");
  let c = t2.ZERO, a = _e(BigInt(o)), i = 1;
  a > 12 ? i = a - 3 : a > 4 ? i = a - 2 : a > 0 && (i = 2);
  let u = pt(i), p = new Array(Number(u) + 1).fill(c), h = Math.floor((e.BITS - 1) / i) * i, f = c;
  for (let g = h; g >= 0; g -= i) {
    p.fill(c);
    for (let m = 0; m < s; m++) {
      let B = r[m], l = Number(B >> BigInt(g) & u);
      p[l] = p[l].add(n[m]);
    }
    let d = c;
    for (let m = p.length - 1, B = c; m > 0; m--) B = B.add(p[m]), d = d.add(B);
    if (f = f.add(d), g !== 0) for (let m = 0; m < i; m++) f = f.double();
  }
  return f;
}
function De(t2, e, n) {
  if (e) {
    if (e.ORDER !== t2) throw new Error("Field.ORDER must match order: Fp == p, Fn == n");
    return qe(e), e;
  } else return k(t2, { isLE: n });
}
function Ge(t2, e, n = {}, r) {
  if (r === void 0 && (r = t2 === "edwards"), !e || typeof e != "object") throw new Error(`expected valid ${t2} CURVE object`);
  for (let i of ["p", "n", "h"]) {
    let u = e[i];
    if (!(typeof u == "bigint" && u > It)) throw new Error(`CURVE.${i} must be positive bigint`);
  }
  let o = De(e.p, n.Fp, r), s = De(e.n, n.Fn, r), a = ["Gx", "Gy", "a", t2 === "weierstrass" ? "b" : "d"];
  for (let i of a) if (!o.isValid(e[i])) throw new Error(`CURVE.${i} must be valid field element of CURVE.Fp`);
  return e = Object.freeze(Object.assign({}, e)), { CURVE: e, Fp: o, Fn: s };
}
function un(t2, e, n, r) {
  let o = t2.sqr(n), s = t2.sqr(r), c = t2.add(t2.mul(e.a, o), s), a = t2.add(t2.ONE, t2.mul(e.d, t2.mul(o, s)));
  return t2.eql(c, a);
}
function ln(t2, e = {}) {
  let n = Ge("edwards", t2, e, e.FpFnLE), { Fp: r, Fn: o } = n, s = n.CURVE, { h: c } = s;
  bt(e, {}, { uvRatio: "function" });
  let a = Jt << BigInt(o.BYTES * 8) - q, i = (B) => r.create(B), u = e.uvRatio || ((B, l) => {
    try {
      return { isValid: true, value: r.sqrt(r.div(B, l)) };
    } catch {
      return { isValid: false, value: J };
    }
  });
  if (!un(r, s, s.Gx, s.Gy)) throw new Error("bad curve params: generator point");
  function p(B, l, w = false) {
    let x = w ? q : J;
    return kt("coordinate " + B, l, x, a), l;
  }
  function h(B) {
    if (!(B instanceof d)) throw new Error("ExtendedPoint expected");
  }
  let f = zt((B, l) => {
    let { X: w, Y: x, Z: _ } = B, A = B.is0();
    l == null && (l = A ? an : r.inv(_));
    let L = i(w * l), H = i(x * l), S = r.mul(_, l);
    if (A) return { x: J, y: q };
    if (S !== q) throw new Error("invZ was invalid");
    return { x: L, y: H };
  }), g = zt((B) => {
    let { a: l, d: w } = s;
    if (B.is0()) throw new Error("bad point: ZERO");
    let { X: x, Y: _, Z: A, T: L } = B, H = i(x * x), S = i(_ * _), b = i(A * A), y = i(b * b), E = i(H * l), v = i(b * i(E + S)), T = i(y + i(w * i(H * S)));
    if (v !== T) throw new Error("bad point: equation left != right (1)");
    let I = i(x * _), O = i(A * L);
    if (I !== O) throw new Error("bad point: equation left != right (2)");
    return true;
  });
  class d {
    constructor(l, w, x, _) {
      this.X = p("x", l), this.Y = p("y", w), this.Z = p("z", x, true), this.T = p("t", _), Object.freeze(this);
    }
    static CURVE() {
      return s;
    }
    static fromAffine(l) {
      if (l instanceof d) throw new Error("extended point not allowed");
      let { x: w, y: x } = l || {};
      return p("x", w), p("y", x), new d(w, x, q, i(w * x));
    }
    static fromBytes(l, w = false) {
      let x = r.BYTES, { a: _, d: A } = s;
      l = Yt(xt(l, x, "point")), At(w, "zip215");
      let L = Yt(l), H = l[x - 1];
      L[x - 1] = H & -129;
      let S = Q(L), b = w ? a : r.ORDER;
      kt("point.y", S, J, b);
      let y = i(S * S), E = i(y - q), v = i(A * y - _), { isValid: T, value: I } = u(E, v);
      if (!T) throw new Error("bad point: invalid y coordinate");
      let O = (I & q) === q, R = (H & 128) !== 0;
      if (!w && I === J && R) throw new Error("bad point: x=0 and x_0=1");
      return R !== O && (I = i(-I)), d.fromAffine({ x: I, y: S });
    }
    static fromHex(l, w = false) {
      return d.fromBytes(D("point", l), w);
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    precompute(l = 8, w = true) {
      return m.createCache(this, l), w || this.multiply(Jt), this;
    }
    assertValidity() {
      g(this);
    }
    equals(l) {
      h(l);
      let { X: w, Y: x, Z: _ } = this, { X: A, Y: L, Z: H } = l, S = i(w * H), b = i(A * _), y = i(x * H), E = i(L * _);
      return S === b && y === E;
    }
    is0() {
      return this.equals(d.ZERO);
    }
    negate() {
      return new d(i(-this.X), this.Y, this.Z, i(-this.T));
    }
    double() {
      let { a: l } = s, { X: w, Y: x, Z: _ } = this, A = i(w * w), L = i(x * x), H = i(Jt * i(_ * _)), S = i(l * A), b = w + x, y = i(i(b * b) - A - L), E = S + L, v = E - H, T = S - L, I = i(y * v), O = i(E * T), R = i(y * T), W = i(v * E);
      return new d(I, O, W, R);
    }
    add(l) {
      h(l);
      let { a: w, d: x } = s, { X: _, Y: A, Z: L, T: H } = this, { X: S, Y: b, Z: y, T: E } = l, v = i(_ * S), T = i(A * b), I = i(H * x * E), O = i(L * y), R = i((_ + A) * (S + b) - v - T), W = O - I, et = O + I, j = i(T - w * v), ut = i(R * W), yt = i(et * j), Ut = i(R * j), oe = i(W * et);
      return new d(ut, yt, oe, Ut);
    }
    subtract(l) {
      return this.add(l.negate());
    }
    multiply(l) {
      if (!o.isValidNot0(l)) throw new Error("invalid scalar: expected 1 <= sc < curve.n");
      let { p: w, f: x } = m.cached(this, l, (_) => gt(d, _));
      return gt(d, [w, x])[0];
    }
    multiplyUnsafe(l, w = d.ZERO) {
      if (!o.isValid(l)) throw new Error("invalid scalar: expected 0 <= sc < curve.n");
      return l === J ? d.ZERO : this.is0() || l === q ? this : m.unsafe(this, l, (x) => gt(d, x), w);
    }
    isSmallOrder() {
      return this.multiplyUnsafe(c).is0();
    }
    isTorsionFree() {
      return m.unsafe(this, s.n).is0();
    }
    toAffine(l) {
      return f(this, l);
    }
    clearCofactor() {
      return c === q ? this : this.multiplyUnsafe(c);
    }
    toBytes() {
      let { x: l, y: w } = this.toAffine(), x = r.toBytes(w);
      return x[x.length - 1] |= l & q ? 128 : 0, x;
    }
    toHex() {
      return ot(this.toBytes());
    }
    toString() {
      return `<Point ${this.is0() ? "ZERO" : this.toHex()}>`;
    }
    get ex() {
      return this.X;
    }
    get ey() {
      return this.Y;
    }
    get ez() {
      return this.Z;
    }
    get et() {
      return this.T;
    }
    static normalizeZ(l) {
      return gt(d, l);
    }
    static msm(l, w) {
      return Lt(d, o, l, w);
    }
    _setWindowSize(l) {
      this.precompute(l);
    }
    toRawBytes() {
      return this.toBytes();
    }
  }
  d.BASE = new d(s.Gx, s.Gy, q, i(s.Gx * s.Gy)), d.ZERO = new d(J, q, q, J), d.Fp = r, d.Fn = o;
  let m = new Tt(d, o.BITS);
  return d.BASE.precompute(8), d;
}
function dn(t2, e, n = {}) {
  if (typeof e != "function") throw new Error('"hash" function param is required');
  bt(n, {}, { adjustScalarBytes: "function", randomBytes: "function", domain: "function", prehash: "function", mapToCurve: "function" });
  let { prehash: r } = n, { BASE: o, Fp: s, Fn: c } = t2, a = n.randomBytes || Mt, i = n.adjustScalarBytes || ((b) => b), u = n.domain || ((b, y, E) => {
    if (At(E, "phflag"), y.length || E) throw new Error("Contexts/pre-hash are not supported");
    return b;
  });
  function p(b) {
    return c.create(Q(b));
  }
  function h(b) {
    let y = x.secretKey;
    b = D("private key", b, y);
    let E = D("hashed private key", e(b), 2 * y), v = i(E.slice(0, y)), T = E.slice(y, 2 * y), I = p(v);
    return { head: v, prefix: T, scalar: I };
  }
  function f(b) {
    let { head: y, prefix: E, scalar: v } = h(b), T = o.multiply(v), I = T.toBytes();
    return { head: y, prefix: E, scalar: v, point: T, pointBytes: I };
  }
  function g(b) {
    return f(b).pointBytes;
  }
  function d(b = Uint8Array.of(), ...y) {
    let E = ft(...y);
    return p(e(u(E, D("context", b), !!r)));
  }
  function m(b, y, E = {}) {
    b = D("message", b), r && (b = r(b));
    let { prefix: v, scalar: T, pointBytes: I } = f(y), O = d(E.context, v, b), R = o.multiply(O).toBytes(), W = d(E.context, R, I, b), et = c.create(O + W * T);
    if (!c.isValid(et)) throw new Error("sign failed: invalid s");
    let j = ft(R, c.toBytes(et));
    return xt(j, x.signature, "result");
  }
  let B = { zip215: true };
  function l(b, y, E, v = B) {
    let { context: T, zip215: I } = v, O = x.signature;
    b = D("signature", b, O), y = D("message", y), E = D("publicKey", E, x.publicKey), I !== void 0 && At(I, "zip215"), r && (y = r(y));
    let R = O / 2, W = b.subarray(0, R), et = Q(b.subarray(R, O)), j, ut, yt;
    try {
      j = t2.fromBytes(E, I), ut = t2.fromBytes(W, I), yt = o.multiplyUnsafe(et);
    } catch {
      return false;
    }
    if (!I && j.isSmallOrder()) return false;
    let Ut = d(T, ut.toBytes(), j.toBytes(), y);
    return ut.add(j.multiplyUnsafe(Ut)).subtract(yt).clearCofactor().is0();
  }
  let w = s.BYTES, x = { secretKey: w, publicKey: w, signature: 2 * w, seed: w };
  function _(b = a(x.seed)) {
    return xt(b, x.seed, "seed");
  }
  function A(b) {
    let y = S.randomSecretKey(b);
    return { secretKey: y, publicKey: g(y) };
  }
  function L(b) {
    return rt(b) && b.length === c.BYTES;
  }
  function H(b, y) {
    try {
      return !!t2.fromBytes(b, y);
    } catch {
      return false;
    }
  }
  let S = { getExtendedPublicKey: f, randomSecretKey: _, isValidSecretKey: L, isValidPublicKey: H, toMontgomery(b) {
    let { y } = t2.fromBytes(b), E = x.publicKey, v = E === 32;
    if (!v && E !== 57) throw new Error("only defined for 25519 and 448");
    let T = v ? s.div(q + y, q - y) : s.div(y - q, y + q);
    return s.toBytes(T);
  }, toMontgomerySecret(b) {
    let y = x.secretKey;
    xt(b, y);
    let E = e(b.subarray(0, y));
    return i(E).subarray(0, y);
  }, randomPrivateKey: _, precompute(b = 8, y = t2.BASE) {
    return y.precompute(b, false);
  } };
  return Object.freeze({ keygen: A, getPublicKey: g, sign: m, verify: l, utils: S, Point: t2, lengths: x });
}
function hn(t2) {
  let e = { a: t2.a, d: t2.d, p: t2.Fp.ORDER, n: t2.n, h: t2.h, Gx: t2.Gx, Gy: t2.Gy }, n = t2.Fp, r = k(e.n, t2.nBitLength, true), o = { Fp: n, Fn: r, uvRatio: t2.uvRatio }, s = { randomBytes: t2.randomBytes, adjustScalarBytes: t2.adjustScalarBytes, domain: t2.domain, prehash: t2.prehash, mapToCurve: t2.mapToCurve };
  return { CURVE: e, curveOpts: o, hash: t2.hash, eddsaOpts: s };
}
function xn(t2, e) {
  let n = e.Point;
  return Object.assign({}, e, { ExtendedPoint: n, CURVE: t2, nBitLength: n.Fn.BITS, nByteLength: n.Fn.BYTES });
}
function je(t2) {
  let { CURVE: e, curveOpts: n, hash: r, eddsaOpts: o } = hn(t2), s = ln(e, n), c = dn(s, r, o);
  return xn(t2, c);
}
function mn(t2) {
  let e = BigInt(10), n = BigInt(20), r = BigInt(40), o = BigInt(80), s = at, a = t2 * t2 % s * t2 % s, i = V(a, Xe, s) * a % s, u = V(i, F, s) * t2 % s, p = V(u, bn, s) * u % s, h = V(p, e, s) * p % s, f = V(h, n, s) * h % s, g = V(f, r, s) * f % s, d = V(g, o, s) * g % s, m = V(d, o, s) * g % s, B = V(m, e, s) * p % s;
  return { pow_p_5_8: V(B, Xe, s) * t2 % s, b2: a };
}
function yn(t2) {
  return t2[0] &= 248, t2[31] &= 127, t2[31] |= 64, t2;
}
function re(t2, e) {
  let n = at, r = U(e * e * e, n), o = U(r * r * e, n), s = mn(t2 * o).pow_p_5_8, c = U(t2 * r * s, n), a = U(e * c * c, n), i = c, u = U(c * te, n), p = a === t2, h = a === U(-t2, n), f = a === U(-t2 * te, n);
  return p && (c = i), (h || f) && (c = u), Y(c, n) && (c = U(-c, n)), { isValid: p || h, value: c };
}
function ke(t2) {
  let { d: e } = mt, n = at, r = (l) => tt.create(l), o = r(ee * t2 * t2), s = r((o + F) * Sn), c = BigInt(-1), a = r((c - e * o) * r(o + e)), { isValid: i, value: u } = re(s, a), p = r(u * t2);
  Y(p, n) || (p = r(-p)), i || (u = p), i || (c = o);
  let h = r(c * (o - F) * An - a), f = u * u, g = r((u + u) * a), d = r(h * En), m = r(F - f), B = r(F + f);
  return new z.Point(r(g * B), r(m * d), r(d * B), r(g * m));
}
function In(t2) {
  Z(t2, 64);
  let e = ne(t2.subarray(0, 32)), n = ke(e), r = ne(t2.subarray(32, 64)), o = ke(r);
  return new K(n.add(o));
}
var nt, ce, Fe, X, wt, _t, N, St, ae, Rt, Dt, st, it, dt, ht, le, de, he, xe, pe, be, ge, $e, Pe, $, P, Zt, me, jt, Gt, Vt, pt, Ft, M, C, ct, ve, Ie, Te, Je, Le, tn, He, Y, on, It, Qt, $t, Ve, Tt, J, q, Jt, an, Ht, pn, F, Xe, ur, bn, gn, at, mt, te, tt, wn, Bn, z, ee, En, _n, Sn, An, Ye, vn, ne, K, hr;
var init_ed25519 = __esm({
  "shared/vendor/reploid/artifacts/vendor/ed25519.js"() {
    nt = typeof globalThis == "object" && "crypto" in globalThis ? globalThis.crypto : void 0;
    ce = typeof Uint8Array.from([]).toHex == "function" && typeof Uint8Array.fromHex == "function";
    Fe = Array.from({ length: 256 }, (t2, e) => e.toString(16).padStart(2, "0"));
    X = { _0: 48, _9: 57, A: 65, F: 70, a: 97, f: 102 };
    wt = class {
    };
    _t = class extends wt {
      constructor(e, n, r, o) {
        super(), this.finished = false, this.length = 0, this.pos = 0, this.destroyed = false, this.blockLen = e, this.outputLen = n, this.padOffset = r, this.isLE = o, this.buffer = new Uint8Array(e), this.view = Bt(this.buffer);
      }
      update(e) {
        qt(this), e = Ct(e), Z(e);
        let { view: n, buffer: r, blockLen: o } = this, s = e.length;
        for (let c = 0; c < s; ) {
          let a = Math.min(o - this.pos, s - c);
          if (a === o) {
            let i = Bt(e);
            for (; o <= s - c; c += o) this.process(i, c);
            continue;
          }
          r.set(e.subarray(c, c + a), this.pos), this.pos += a, c += a, this.pos === o && (this.process(n, 0), this.pos = 0);
        }
        return this.length += e.length, this.roundClean(), this;
      }
      digestInto(e) {
        qt(this), ie(e, this), this.finished = true;
        let { buffer: n, view: r, blockLen: o, isLE: s } = this, { pos: c } = this;
        n[c++] = 128, lt(this.buffer.subarray(c)), this.padOffset > o - c && (this.process(r, 0), c = 0);
        for (let h = c; h < o; h++) n[h] = 0;
        ze(r, o - 8, BigInt(this.length * 8), s), this.process(r, 0);
        let a = Bt(e), i = this.outputLen;
        if (i % 4) throw new Error("_sha2: outputLen should be aligned to 32bit");
        let u = i / 4, p = this.get();
        if (u > p.length) throw new Error("_sha2: outputLen bigger than state");
        for (let h = 0; h < u; h++) a.setUint32(4 * h, p[h], s);
      }
      digest() {
        let { buffer: e, outputLen: n } = this;
        this.digestInto(e);
        let r = e.slice(0, n);
        return this.destroy(), r;
      }
      _cloneInto(e) {
        e || (e = new this.constructor()), e.set(...this.get());
        let { blockLen: n, buffer: r, length: o, finished: s, destroyed: c, pos: a } = this;
        return e.destroyed = c, e.finished = s, e.length = o, e.pos = a, o % n && e.buffer.set(r), e;
      }
      clone() {
        return this._cloneInto();
      }
    };
    N = Uint32Array.from([1779033703, 4089235720, 3144134277, 2227873595, 1013904242, 4271175723, 2773480762, 1595750129, 1359893119, 2917565137, 2600822924, 725511199, 528734635, 4215389547, 1541459225, 327033209]);
    St = BigInt(4294967295);
    ae = BigInt(32);
    Rt = (t2, e, n) => t2 >>> n;
    Dt = (t2, e, n) => t2 << 32 - n | e >>> n;
    st = (t2, e, n) => t2 >>> n | e << 32 - n;
    it = (t2, e, n) => t2 << 32 - n | e >>> n;
    dt = (t2, e, n) => t2 << 64 - n | e >>> n - 32;
    ht = (t2, e, n) => t2 >>> n - 32 | e << 64 - n;
    le = (t2, e, n) => (t2 >>> 0) + (e >>> 0) + (n >>> 0);
    de = (t2, e, n, r) => e + n + r + (t2 / 2 ** 32 | 0) | 0;
    he = (t2, e, n, r) => (t2 >>> 0) + (e >>> 0) + (n >>> 0) + (r >>> 0);
    xe = (t2, e, n, r, o) => e + n + r + o + (t2 / 2 ** 32 | 0) | 0;
    pe = (t2, e, n, r, o) => (t2 >>> 0) + (e >>> 0) + (n >>> 0) + (r >>> 0) + (o >>> 0);
    be = (t2, e, n, r, o, s) => e + n + r + o + s + (t2 / 2 ** 32 | 0) | 0;
    ge = ue(["0x428a2f98d728ae22", "0x7137449123ef65cd", "0xb5c0fbcfec4d3b2f", "0xe9b5dba58189dbbc", "0x3956c25bf348b538", "0x59f111f1b605d019", "0x923f82a4af194f9b", "0xab1c5ed5da6d8118", "0xd807aa98a3030242", "0x12835b0145706fbe", "0x243185be4ee4b28c", "0x550c7dc3d5ffb4e2", "0x72be5d74f27b896f", "0x80deb1fe3b1696b1", "0x9bdc06a725c71235", "0xc19bf174cf692694", "0xe49b69c19ef14ad2", "0xefbe4786384f25e3", "0x0fc19dc68b8cd5b5", "0x240ca1cc77ac9c65", "0x2de92c6f592b0275", "0x4a7484aa6ea6e483", "0x5cb0a9dcbd41fbd4", "0x76f988da831153b5", "0x983e5152ee66dfab", "0xa831c66d2db43210", "0xb00327c898fb213f", "0xbf597fc7beef0ee4", "0xc6e00bf33da88fc2", "0xd5a79147930aa725", "0x06ca6351e003826f", "0x142929670a0e6e70", "0x27b70a8546d22ffc", "0x2e1b21385c26c926", "0x4d2c6dfc5ac42aed", "0x53380d139d95b3df", "0x650a73548baf63de", "0x766a0abb3c77b2a8", "0x81c2c92e47edaee6", "0x92722c851482353b", "0xa2bfe8a14cf10364", "0xa81a664bbc423001", "0xc24b8b70d0f89791", "0xc76c51a30654be30", "0xd192e819d6ef5218", "0xd69906245565a910", "0xf40e35855771202a", "0x106aa07032bbd1b8", "0x19a4c116b8d2d0c8", "0x1e376c085141ab53", "0x2748774cdf8eeb99", "0x34b0bcb5e19b48a8", "0x391c0cb3c5c95a63", "0x4ed8aa4ae3418acb", "0x5b9cca4f7763e373", "0x682e6ff3d6b2b8a3", "0x748f82ee5defb2fc", "0x78a5636f43172f60", "0x84c87814a1f0ab72", "0x8cc702081a6439ec", "0x90befffa23631e28", "0xa4506cebde82bde9", "0xbef9a3f7b2c67915", "0xc67178f2e372532b", "0xca273eceea26619c", "0xd186b8c721c0c207", "0xeada7dd6cde0eb1e", "0xf57d4f7fee6ed178", "0x06f067aa72176fba", "0x0a637dc5a2c898a6", "0x113f9804bef90dae", "0x1b710b35131c471b", "0x28db77f523047d84", "0x32caab7b40c72493", "0x3c9ebe0a15c9bebc", "0x431d67c49c100d4c", "0x4cc5d4becb3e42b6", "0x597f299cfc657e2a", "0x5fcb6fab3ad6faec", "0x6c44198c4a475817"].map((t2) => BigInt(t2)));
    $e = ge[0];
    Pe = ge[1];
    $ = new Uint32Array(80);
    P = new Uint32Array(80);
    Zt = class extends _t {
      constructor(e = 64) {
        super(128, e, 16, false), this.Ah = N[0] | 0, this.Al = N[1] | 0, this.Bh = N[2] | 0, this.Bl = N[3] | 0, this.Ch = N[4] | 0, this.Cl = N[5] | 0, this.Dh = N[6] | 0, this.Dl = N[7] | 0, this.Eh = N[8] | 0, this.El = N[9] | 0, this.Fh = N[10] | 0, this.Fl = N[11] | 0, this.Gh = N[12] | 0, this.Gl = N[13] | 0, this.Hh = N[14] | 0, this.Hl = N[15] | 0;
      }
      get() {
        let { Ah: e, Al: n, Bh: r, Bl: o, Ch: s, Cl: c, Dh: a, Dl: i, Eh: u, El: p, Fh: h, Fl: f, Gh: g, Gl: d, Hh: m, Hl: B } = this;
        return [e, n, r, o, s, c, a, i, u, p, h, f, g, d, m, B];
      }
      set(e, n, r, o, s, c, a, i, u, p, h, f, g, d, m, B) {
        this.Ah = e | 0, this.Al = n | 0, this.Bh = r | 0, this.Bl = o | 0, this.Ch = s | 0, this.Cl = c | 0, this.Dh = a | 0, this.Dl = i | 0, this.Eh = u | 0, this.El = p | 0, this.Fh = h | 0, this.Fl = f | 0, this.Gh = g | 0, this.Gl = d | 0, this.Hh = m | 0, this.Hl = B | 0;
      }
      process(e, n) {
        for (let x = 0; x < 16; x++, n += 4) $[x] = e.getUint32(n), P[x] = e.getUint32(n += 4);
        for (let x = 16; x < 80; x++) {
          let _ = $[x - 15] | 0, A = P[x - 15] | 0, L = st(_, A, 1) ^ st(_, A, 8) ^ Rt(_, A, 7), H = it(_, A, 1) ^ it(_, A, 8) ^ Dt(_, A, 7), S = $[x - 2] | 0, b = P[x - 2] | 0, y = st(S, b, 19) ^ dt(S, b, 61) ^ Rt(S, b, 6), E = it(S, b, 19) ^ ht(S, b, 61) ^ Dt(S, b, 6), v = he(H, E, P[x - 7], P[x - 16]), T = xe(v, L, y, $[x - 7], $[x - 16]);
          $[x] = T | 0, P[x] = v | 0;
        }
        let { Ah: r, Al: o, Bh: s, Bl: c, Ch: a, Cl: i, Dh: u, Dl: p, Eh: h, El: f, Fh: g, Fl: d, Gh: m, Gl: B, Hh: l, Hl: w } = this;
        for (let x = 0; x < 80; x++) {
          let _ = st(h, f, 14) ^ st(h, f, 18) ^ dt(h, f, 41), A = it(h, f, 14) ^ it(h, f, 18) ^ ht(h, f, 41), L = h & g ^ ~h & m, H = f & d ^ ~f & B, S = pe(w, A, H, Pe[x], P[x]), b = be(S, l, _, L, $e[x], $[x]), y = S | 0, E = st(r, o, 28) ^ dt(r, o, 34) ^ dt(r, o, 39), v = it(r, o, 28) ^ ht(r, o, 34) ^ ht(r, o, 39), T = r & s ^ r & a ^ s & a, I = o & c ^ o & i ^ c & i;
          l = m | 0, w = B | 0, m = g | 0, B = d | 0, g = h | 0, d = f | 0, { h, l: f } = G(u | 0, p | 0, b | 0, y | 0), u = a | 0, p = i | 0, a = s | 0, i = c | 0, s = r | 0, c = o | 0;
          let O = le(y, v, I);
          r = de(O, b, E, T), o = O | 0;
        }
        ({ h: r, l: o } = G(this.Ah | 0, this.Al | 0, r | 0, o | 0)), { h: s, l: c } = G(this.Bh | 0, this.Bl | 0, s | 0, c | 0), { h: a, l: i } = G(this.Ch | 0, this.Cl | 0, a | 0, i | 0), { h: u, l: p } = G(this.Dh | 0, this.Dl | 0, u | 0, p | 0), { h, l: f } = G(this.Eh | 0, this.El | 0, h | 0, f | 0), { h: g, l: d } = G(this.Fh | 0, this.Fl | 0, g | 0, d | 0), { h: m, l: B } = G(this.Gh | 0, this.Gl | 0, m | 0, B | 0), { h: l, l: w } = G(this.Hh | 0, this.Hl | 0, l | 0, w | 0), this.set(r, o, s, c, a, i, u, p, h, f, g, d, m, B, l, w);
      }
      roundClean() {
        lt($, P);
      }
      destroy() {
        lt(this.buffer), this.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
      }
    };
    me = fe(() => new Zt());
    jt = BigInt(0);
    Gt = BigInt(1);
    Vt = (t2) => typeof t2 == "bigint" && jt <= t2;
    pt = (t2) => (Gt << BigInt(t2)) - Gt;
    Ft = () => {
      throw new Error("not implemented");
    };
    M = BigInt(0);
    C = BigInt(1);
    ct = BigInt(2);
    ve = BigInt(3);
    Ie = BigInt(4);
    Te = BigInt(5);
    Je = BigInt(7);
    Le = BigInt(8);
    tn = BigInt(9);
    He = BigInt(16);
    Y = (t2, e) => (U(t2, e) & C) === C;
    on = ["create", "isValid", "is0", "neg", "inv", "sqrt", "sqr", "eql", "add", "sub", "mul", "pow", "div", "addN", "subN", "mulN", "sqrN"];
    It = BigInt(0);
    Qt = BigInt(1);
    $t = /* @__PURE__ */ new WeakMap();
    Ve = /* @__PURE__ */ new WeakMap();
    Tt = class {
      constructor(e, n) {
        this.BASE = e.BASE, this.ZERO = e.ZERO, this.Fn = e.Fn, this.bits = n;
      }
      _unsafeLadder(e, n, r = this.ZERO) {
        let o = e;
        for (; n > It; ) n & Qt && (r = r.add(o)), o = o.double(), n >>= Qt;
        return r;
      }
      precomputeWindow(e, n) {
        let { windows: r, windowSize: o } = Wt(n, this.bits), s = [], c = e, a = c;
        for (let i = 0; i < r; i++) {
          a = c, s.push(a);
          for (let u = 1; u < o; u++) a = a.add(c), s.push(a);
          c = a.double();
        }
        return s;
      }
      wNAF(e, n, r) {
        if (!this.Fn.isValid(r)) throw new Error("invalid scalar");
        let o = this.ZERO, s = this.BASE, c = Wt(e, this.bits);
        for (let a = 0; a < c.windows; a++) {
          let { nextN: i, offset: u, isZero: p, isNeg: h, isNegF: f, offsetF: g } = Me(r, a, c);
          r = i, p ? s = s.add(Ce(f, n[g])) : o = o.add(Ce(h, n[u]));
        }
        return Re(r), { p: o, f: s };
      }
      wNAFUnsafe(e, n, r, o = this.ZERO) {
        let s = Wt(e, this.bits);
        for (let c = 0; c < s.windows && r !== It; c++) {
          let { nextN: a, offset: i, isZero: u, isNeg: p } = Me(r, c, s);
          if (r = a, !u) {
            let h = n[i];
            o = o.add(p ? h.negate() : h);
          }
        }
        return Re(r), o;
      }
      getPrecomputes(e, n, r) {
        let o = $t.get(n);
        return o || (o = this.precomputeWindow(n, e), e !== 1 && (typeof r == "function" && (o = r(o)), $t.set(n, o))), o;
      }
      cached(e, n, r) {
        let o = Pt(e);
        return this.wNAF(o, this.getPrecomputes(o, e, r), n);
      }
      unsafe(e, n, r, o) {
        let s = Pt(e);
        return s === 1 ? this._unsafeLadder(e, n, o) : this.wNAFUnsafe(s, this.getPrecomputes(s, e, r), n, o);
      }
      createCache(e, n) {
        Ze(n, this.bits), Ve.set(e, n), $t.delete(e);
      }
      hasCache(e) {
        return Pt(e) !== 1;
      }
    };
    J = BigInt(0);
    q = BigInt(1);
    Jt = BigInt(2);
    an = BigInt(8);
    Ht = class {
      constructor(e) {
        this.ep = e;
      }
      static fromBytes(e) {
        Ft();
      }
      static fromHex(e) {
        Ft();
      }
      get x() {
        return this.toAffine().x;
      }
      get y() {
        return this.toAffine().y;
      }
      clearCofactor() {
        return this;
      }
      assertValidity() {
        this.ep.assertValidity();
      }
      toAffine(e) {
        return this.ep.toAffine(e);
      }
      toHex() {
        return ot(this.toBytes());
      }
      toString() {
        return this.toHex();
      }
      isTorsionFree() {
        return true;
      }
      isSmallOrder() {
        return false;
      }
      add(e) {
        return this.assertSame(e), this.init(this.ep.add(e.ep));
      }
      subtract(e) {
        return this.assertSame(e), this.init(this.ep.subtract(e.ep));
      }
      multiply(e) {
        return this.init(this.ep.multiply(e));
      }
      multiplyUnsafe(e) {
        return this.init(this.ep.multiplyUnsafe(e));
      }
      double() {
        return this.init(this.ep.double());
      }
      negate() {
        return this.init(this.ep.negate());
      }
      precompute(e, n) {
        return this.init(this.ep.precompute(e, n));
      }
      toRawBytes() {
        return this.toBytes();
      }
    };
    pn = BigInt(0);
    F = BigInt(1);
    Xe = BigInt(2);
    ur = BigInt(3);
    bn = BigInt(5);
    gn = BigInt(8);
    at = BigInt("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffed");
    mt = { p: at, n: BigInt("0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed"), h: gn, a: BigInt("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffec"), d: BigInt("0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3"), Gx: BigInt("0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51a"), Gy: BigInt("0x6666666666666666666666666666666666666666666666666666666666666658") };
    te = BigInt("19681161376707505956807079304988542015446066515923890162744021073123829784752");
    tt = k(mt.p, { isLE: true });
    wn = k(mt.n, { isLE: true });
    Bn = { ...mt, Fp: tt, hash: me, adjustScalarBytes: yn, uvRatio: re };
    z = je(Bn);
    ee = te;
    En = BigInt("25063068953384623474111414158702152701244531502492656460079210482610430750235");
    _n = BigInt("54469307008909316920995813868745141605393597292927456921205312896311721017578");
    Sn = BigInt("1159843021668779879193775521855586647937357759715417654439879720876111806838");
    An = BigInt("40440834346308536858101042469323190826248399146238708352240133220865137265952");
    Ye = (t2) => re(F, t2);
    vn = BigInt("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff");
    ne = (t2) => z.Point.Fp.create(Q(t2) & vn);
    K = class t extends Ht {
      constructor(e) {
        super(e);
      }
      static fromAffine(e) {
        return new t(z.Point.fromAffine(e));
      }
      assertSame(e) {
        if (!(e instanceof t)) throw new Error("RistrettoPoint expected");
      }
      init(e) {
        return new t(e);
      }
      static hashToCurve(e) {
        return In(D("ristrettoHash", e, 64));
      }
      static fromBytes(e) {
        Z(e, 32);
        let { a: n, d: r } = mt, o = at, s = (_) => tt.create(_), c = ne(e);
        if (!Ee(tt.toBytes(c), e) || Y(c, o)) throw new Error("invalid ristretto255 encoding 1");
        let a = s(c * c), i = s(F + n * a), u = s(F - n * a), p = s(i * i), h = s(u * u), f = s(n * r * p - h), { isValid: g, value: d } = Ye(s(f * h)), m = s(d * u), B = s(d * m * f), l = s((c + c) * m);
        Y(l, o) && (l = s(-l));
        let w = s(i * B), x = s(l * w);
        if (!g || Y(x, o) || w === pn) throw new Error("invalid ristretto255 encoding 2");
        return new t(new z.Point(l, w, F, x));
      }
      static fromHex(e) {
        return t.fromBytes(D("ristrettoHex", e, 32));
      }
      static msm(e, n) {
        return Lt(t, z.Point.Fn, e, n);
      }
      toBytes() {
        let { X: e, Y: n, Z: r, T: o } = this.ep, s = at, c = (B) => tt.create(B), a = c(c(r + n) * c(r - n)), i = c(e * n), u = c(i * i), { value: p } = Ye(c(a * u)), h = c(p * a), f = c(p * i), g = c(h * f * o), d;
        if (Y(o * g, s)) {
          let B = c(n * ee), l = c(e * ee);
          e = B, n = l, d = c(h * _n);
        } else d = f;
        Y(e * g, s) && (n = c(-n));
        let m = c((r - n) * d);
        return Y(m, s) && (m = c(-m)), tt.toBytes(m);
      }
      equals(e) {
        this.assertSame(e);
        let { X: n, Y: r } = this.ep, { X: o, Y: s } = e.ep, c = (u) => tt.create(u), a = c(n * s) === c(r * o), i = c(r * s) === c(n * o);
        return a || i;
      }
      is0() {
        return this.equals(t.ZERO);
      }
    };
    K.BASE = new K(z.Point.BASE);
    K.ZERO = new K(z.Point.ZERO);
    K.Fp = tt;
    K.Fn = wn;
    hr = (t2, e, n) => z.verify(t2, e, n, { zip215: false });
  }
});

// shared/vendor/reploid/artifacts/binary.js
function bytesToBase64(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(binary);
}
function base64ToBytes(value) {
  const text = String(value || "");
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(text, "base64"));
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}
function toBase64Url(value) {
  return bytesToBase64(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromBase64Url(value) {
  const text = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  return base64ToBytes(text.padEnd(Math.ceil(text.length / 4) * 4, "="));
}

// shared/vendor/reploid/artifacts/canonical-json.js
function canonicalizeWith(compare, { undefinedValues = "reject" } = {}) {
  if (!["reject", "json"].includes(undefinedValues)) throw new TypeError("Unknown canonical JSON undefined policy");
  const active = /* @__PURE__ */ new Set();
  const serialize = (value) => {
    if (value === void 0 && undefinedValues === "json") return "null";
    if (value === null || typeof value !== "object") {
      const encoded = JSON.stringify(value);
      if (encoded === void 0) throw new TypeError("Canonical JSON requires JSON values");
      return encoded;
    }
    if (active.has(value)) throw new TypeError("Canonical JSON cannot encode cycles");
    active.add(value);
    try {
      if (Array.isArray(value)) {
        const items = [];
        for (let index = 0; index < value.length; index++) {
          items.push(serialize(Object.hasOwn(value, index) ? value[index] : void 0));
        }
        return `[${items.join(",")}]`;
      }
      const entries = [];
      for (const key of Object.keys(value).sort(compare)) {
        const item = value[key];
        if (item === void 0 && undefinedValues === "json") continue;
        entries.push(`${JSON.stringify(key)}:${serialize(item)}`);
      }
      return `{${entries.join(",")}}`;
    } finally {
      active.delete(value);
    }
  };
  return serialize;
}
var canonicalize = canonicalizeWith();

// shared/vendor/reploid/hashing.js
var textEncoder = new TextEncoder();
var bytesToHex = (bytes) => Array.from(bytes).map((byte) => byte.toString(16).padStart(2, "0")).join("");
async function sha256Bytes(value, cryptoApi = globalThis.crypto) {
  const subtle = (cryptoApi || globalThis.crypto)?.subtle;
  if (!subtle) throw new Error("WebCrypto unavailable");
  return subtle.digest("SHA-256", value instanceof Uint8Array ? value : textEncoder.encode(String(value)));
}
async function sha256HexUnprefixed(value, cryptoApi = globalThis.crypto) {
  return bytesToHex(new Uint8Array(await sha256Bytes(value, cryptoApi)));
}

// shared/vendor/reploid/artifacts/signatures.js
var textEncoder2 = new TextEncoder();

// shared/vendor/reploid/contracts/identifiers.js
var PARTICIPANT_ID_PATTERN = /^peer:[a-f0-9]{24}$/;
var DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
var HEX_DIGEST_PATTERN = /^[a-f0-9]{64}$/;
var CONNECTION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,127}$/i;
var MAX_RECORD_ID_LENGTH = 256;
var isParticipantId = (value) => typeof value === "string" && PARTICIPANT_ID_PATTERN.test(value);
var isDigest = (value) => typeof value === "string" && DIGEST_PATTERN.test(value);
var isHexDigest = (value) => typeof value === "string" && HEX_DIGEST_PATTERN.test(value);
var isConnectionId = (value) => typeof value === "string" && CONNECTION_ID_PATTERN.test(value);
var isRecordId = (value) => typeof value === "string" && value.length > 0 && value.length <= MAX_RECORD_ID_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);
var isAccountId = isRecordId;
var isEnrollmentId = isRecordId;
function isComputerId(value, basis = null) {
  if (basis === "signing-key") return isParticipantId(value);
  if (basis === "ledger-enrollment") return isEnrollmentId(value);
  return basis === null && (isParticipantId(value) || isEnrollmentId(value));
}

// shared/vendor/reploid/artifacts/identity.js
var encoder = new TextEncoder();
var getCryptoApi = (cryptoApi) => {
  const api = cryptoApi || globalThis.crypto;
  if (!api?.subtle) {
    throw new Error("WebCrypto unavailable");
  }
  return api;
};
var SUPPORTED_ALGORITHMS = /* @__PURE__ */ new Set(["Ed25519", "ECDSA"]);
var CLASSICAL_JWK_FIELDS = ["kty", "crv", "x", "y", "n", "e"];
var PQC_JWK_FIELDS = ["kty", "alg", "crv", "x", "y", "pub"];
var trimField = (value) => String(value || "").trim();
var hasText = (value) => typeof value === "string" && value.length > 0;
var pickNullableFields = (source, keys) => Object.fromEntries(keys.map((key) => [key, source[key] || null]));
function inferIdentityAlgorithm(bundleOrJwk = {}) {
  const algorithm = trimField(bundleOrJwk?.algorithm);
  if (SUPPORTED_ALGORITHMS.has(algorithm)) return algorithm;
  if (algorithm) throw new TypeError(`Unsupported signing algorithm: ${algorithm}`);
  const jwk = bundleOrJwk?.publicJwk || bundleOrJwk;
  const crv = trimField(jwk?.crv);
  if (crv === "Ed25519") return "Ed25519";
  if (crv === "P-256" || trimField(jwk?.kty) === "EC") return "ECDSA";
  throw new TypeError(`Unsupported signing algorithm: ${crv || trimField(jwk?.kty) || "unknown"}`);
}
function getIdentityImportAlgorithm(bundleOrJwk = {}) {
  return inferIdentityAlgorithm(bundleOrJwk) === "Ed25519" ? { name: "Ed25519" } : { name: "ECDSA", namedCurve: "P-256" };
}
function getIdentitySignAlgorithm(bundleOrJwk = {}) {
  return inferIdentityAlgorithm(bundleOrJwk) === "Ed25519" ? { name: "Ed25519" } : { name: "ECDSA", hash: "SHA-256" };
}
function buildPublicKeyDigestShape(publicJwk) {
  if (!publicJwk || typeof publicJwk !== "object") {
    throw new TypeError("Public key material is required to derive a peerId");
  }
  const keys = Array.isArray(publicJwk.keys) && publicJwk.keys.length > 0 ? publicJwk.keys : null;
  if (hasText(publicJwk.pub) || keys) {
    return { v: 2, ...pickNullableFields(publicJwk, PQC_JWK_FIELDS), keys };
  }
  if (!hasText(publicJwk.x) && !hasText(publicJwk.n)) {
    throw new TypeError("Public key material is required to derive a peerId");
  }
  return pickNullableFields(publicJwk, CLASSICAL_JWK_FIELDS);
}
async function createPeerIdFromPublicJwk(publicJwk, cryptoApi = globalThis.crypto) {
  const publicShape = buildPublicKeyDigestShape(publicJwk);
  const digest2 = await sha256HexUnprefixed(canonicalize(publicShape), getCryptoApi(cryptoApi));
  return `peer:${digest2.slice(0, 24)}`;
}
async function importVerificationKey(bundleOrJwk, cryptoApi = globalThis.crypto) {
  const publicJwk = bundleOrJwk?.publicJwk || bundleOrJwk;
  if (!publicJwk) {
    throw new Error("Missing public JWK");
  }
  return getCryptoApi(cryptoApi).subtle.importKey(
    "jwk",
    publicJwk,
    getIdentityImportAlgorithm(publicJwk),
    false,
    ["verify"]
  );
}
async function verifyIdentitySignature(publicJwk, signature, message, cryptoApi = globalThis.crypto) {
  const algorithm = getIdentitySignAlgorithm(publicJwk);
  try {
    const key2 = await importVerificationKey(publicJwk, cryptoApi);
    return await getCryptoApi(cryptoApi).subtle.verify(algorithm, key2, signature, message);
  } catch (error) {
    if (algorithm.name !== "Ed25519" || error?.name !== "NotSupportedError") throw error;
  }
  if (publicJwk.kty !== "OKP" || publicJwk.crv !== "Ed25519" || typeof publicJwk.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(publicJwk.x) || publicJwk.d !== void 0 || publicJwk.alg !== void 0 && publicJwk.alg !== "EdDSA" && publicJwk.alg !== "Ed25519" || publicJwk.use !== void 0 && publicJwk.use !== "sig" || publicJwk.key_ops !== void 0 && (!Array.isArray(publicJwk.key_ops) || publicJwk.key_ops.length !== 1 || publicJwk.key_ops[0] !== "verify")) return false;
  const key = fromBase64Url(publicJwk.x);
  if (toBase64Url(key) !== publicJwk.x || signature.byteLength !== 64) return false;
  const { verifyEd25519 } = await Promise.resolve().then(() => (init_ed25519(), ed25519_exports)).catch((cause) => {
    throw new Error("This browser couldn\u2019t verify this computer\u2019s identity.", { cause });
  });
  return verifyEd25519(signature, message, key);
}
function encodeBytes(value) {
  return encoder.encode(String(value || ""));
}

// shared/vendor/reploid/artifacts/event-signature.js
async function verifyEventSignature(event, cryptoApi = globalThis.crypto) {
  if (!event?.signature?.publicJwk || !event?.signature?.value) return false;
  try {
    const signerId = await createPeerIdFromPublicJwk(event.signature.publicJwk, cryptoApi);
    if (signerId !== event.signature.signerId) return false;
    return await verifyIdentitySignature(
      event.signature.publicJwk,
      fromBase64Url(event.signature.value),
      encodeBytes(event.eventHash),
      cryptoApi
    );
  } catch {
    return false;
  }
}

// shared/vendor/reploid/artifacts/whole-model-receipt.js
var RECEIPT_USAGES = Object.freeze(["raw-model-tokens/v1", "reploid.mesh-operation-units/v1"]);

// shared/vendor/reploid/contracts/partition.js
var partitionIdentityKeys = Object.freeze(["modelId", "modelIdentity", "planId", "threadId", "attemptId", "participantA", "participantB"]);
var partitionActions = Object.freeze([
  "mesh.execute_partition_a",
  "mesh.execute_partition_b",
  "mesh.transfer_intermediate_activation",
  "mesh.transfer_token_context",
  "mesh.transfer_partition_output"
]);
var assertPartition = (value, message) => {
  if (!value) throw new Error(message);
};

// shared/vendor/reploid/chat/execution-policy.js
var freeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
var EXECUTION_ERROR_CODES = Object.freeze({
  CONFIDENTIAL_EXECUTION_UNAVAILABLE: "CONFIDENTIAL_EXECUTION_UNAVAILABLE",
  LEAKAGE_NOT_ALLOWED: "LEAKAGE_NOT_ALLOWED",
  EXECUTION_PLAN_EXPIRED: "EXECUTION_PLAN_EXPIRED",
  EXECUTION_PLAN_CHANGED: "EXECUTION_PLAN_CHANGED",
  RESULT_UNVERIFIED: "RESULT_UNVERIFIED",
  EXECUTION_REQUEST_INVALID: "EXECUTION_REQUEST_INVALID",
  EXECUTION_ROUTE_UNAVAILABLE: "EXECUTION_ROUTE_UNAVAILABLE"
});
var EXECUTION_METADATA = Object.freeze(["model-id", "timing", "length", "access-patterns"]);
var metadata = [...EXECUTION_METADATA];
var plaintextLeakage = [...metadata, "plaintext"];
var PLAINTEXT_METADATA = ["model-id", "timing", "length", "access-patterns"];
var EDGES_BACKEND = "doppler-partition-edges/v1";
var EXECUTION_BACKENDS = freeze({
  "doppler-plaintext/v1": { computation: "plaintext", protocol: null, executorsReadContent: true, metadata: [...PLAINTEXT_METADATA] },
  "doppler-partition-plaintext/v1": { computation: "plaintext", protocol: null, executorsReadContent: true, metadata: [...PLAINTEXT_METADATA] },
  [EDGES_BACKEND]: {
    computation: "plaintext",
    protocol: null,
    executorsReadContent: false,
    executorsReadActivations: true,
    metadata: [...PLAINTEXT_METADATA]
  }
});
var PROTECTIONS = Object.freeze(["plaintext", "secret-sharing", "homomorphic", "attested"]);
var ROUTE_KINDS = Object.freeze(["local", "remote", "split", "split-local-edges"]);
var EXECUTION_ROUTES = Object.freeze([...ROUTE_KINDS, "auto"]);
var PROTECTION_ROUTES = Object.freeze({
  plaintext: Object.freeze(["local", "remote", "split", "split-local-edges", "auto"]),
  "secret-sharing": Object.freeze(["split", "auto"]),
  homomorphic: Object.freeze(["remote", "auto"]),
  attested: Object.freeze(["remote", "auto"])
});
var AUTO_ROUTES = Object.freeze({
  plaintext: Object.freeze(["local", "remote", "split"]),
  "secret-sharing": Object.freeze(["split"]),
  homomorphic: Object.freeze(["remote"]),
  attested: Object.freeze(["remote"])
});
var plaintextBackends = Object.keys(EXECUTION_BACKENDS);

// shared/vendor/reploid/mesh/request-delivery.js
var DELIVERY_PROTOCOL = 1;
var PATH_DELIVERY_PROTOCOL = 2;
var DELIVERY_PROTOCOLS = Object.freeze([DELIVERY_PROTOCOL, PATH_DELIVERY_PROTOCOL]);
var DELIVERY_STAGES = Object.freeze(["admit", "request"]);
var PATH_EVENTS = Object.freeze(["resent", "path-opened", "path-failed", "ice-restart", "ice-restarted", "ice-restart-failed"]);

// shared/vendor/reploid/rules/contribution.rules.json
var contribution_rules_default = {
  outputPointsPer1k: 1,
  inputPointsPer1k: 0.25,
  diversityBonus: 0.15,
  repeatedPairCap: 3,
  minCountedTokens: 128,
  scoreHalfLifeMs: 2592e6
};

// shared/vendor/reploid/contracts/computer-records.js
var COMPUTER_SCHEMA = "reploid.computer/1";
var OFFER_SCHEMA = "reploid.offer/1";
var CONNECTION_ASSISTANCE_SCHEMA = "reploid.connection-assistance/1";
var OPERATION_ROLES_SCHEMA = "reploid.operation-roles/1";
var OFFER_KINDS = Object.freeze(["weight-supply", "inference"]);
var OFFER_READINESS = Object.freeze(["preparing", "ready", "busy", "stopping", "failed", "unavailable"]);
var INFERENCE_EXECUTIONS = Object.freeze(["whole-model", "model-stage"]);
var IDENTITY_BASES = Object.freeze(["signing-key", "ledger-enrollment"]);
var OPERATION_KINDS = Object.freeze(["inference", "weight-transfer"]);
var FILE_HASH_ALGORITHMS = Object.freeze(["sha256", "blake3"]);
var LIMITS = Object.freeze({ connections: 64, participantIds: 64, identities: 64, files: 4096 });
var isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var isCount = (value) => Number.isSafeInteger(value) && value >= 0;
var isTime = (value) => value === null || isCount(value);
var unique = (values) => new Set(values).size === values.length;
var ContractError = class extends TypeError {
  constructor(schema, problems) {
    super(`Invalid ${schema}: ${problems.join("; ")}`);
    this.code = "CONTRACT_INVALID";
    this.schema = schema;
    this.problems = problems;
  }
};
var digestList = (value, path, problems, max = LIMITS.identities) => {
  if (!Array.isArray(value) || value.length > max || !value.every(isDigest) || !unique(value)) problems.push(`${path} must be distinct sha256 digests`);
};
function inferenceScopeProblems(scope, problems) {
  if (!isObject(scope)) {
    problems.push("scope must be an object");
    return;
  }
  if (!(scope.modelId === null || isRecordId(scope.modelId))) problems.push("scope.modelId must be a model ID or null");
  digestList(scope.modelIdentities, "scope.modelIdentities", problems);
  digestList(scope.adapterIdentities, "scope.adapterIdentities", problems);
  if (!INFERENCE_EXECUTIONS.includes(scope.execution)) problems.push(`scope.execution must be one of ${INFERENCE_EXECUTIONS.join(", ")}`);
  if (!(scope.stageIndex === null || scope.execution === "model-stage" && isCount(scope.stageIndex))) {
    problems.push("scope.stageIndex is a model-stage index or null");
  }
  if (!(scope.availableSlots === null || isCount(scope.availableSlots))) problems.push("scope.availableSlots must be a count or null");
}
function weightScopeProblems(scope, problems) {
  if (!isObject(scope)) {
    problems.push("scope must be an object");
    return;
  }
  digestList(scope.modelIdentities, "scope.modelIdentities", problems);
  digestList(scope.pieceIndexDigests, "scope.pieceIndexDigests", problems, LIMITS.files);
  if (!Array.isArray(scope.files) || scope.files.length > LIMITS.files || !scope.files.every((file) => isObject(file) && FILE_HASH_ALGORITHMS.includes(file.hashAlgorithm) && isHexDigest(file.hash) && Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0)) {
    problems.push("scope.files must be { hashAlgorithm, hash, sizeBytes } entries");
  }
  if (!(scope.maxStorageBytes === null || isCount(scope.maxStorageBytes))) problems.push("scope.maxStorageBytes must be a byte count or null");
}
function offerProblems(offer) {
  const problems = [];
  if (!isObject(offer)) return ["offer must be an object"];
  if (offer.schema !== OFFER_SCHEMA) problems.push(`schema must be ${OFFER_SCHEMA}`);
  if (!OFFER_KINDS.includes(offer.kind)) problems.push(`kind must be one of ${OFFER_KINDS.join(", ")}`);
  if (!(offer.connectionId === null || isConnectionId(offer.connectionId))) problems.push("connectionId must be a transport session ID or null");
  if (!OFFER_READINESS.includes(offer.readiness)) problems.push(`readiness must be one of ${OFFER_READINESS.join(", ")}`);
  if (typeof offer.paused !== "boolean") problems.push("paused must be a boolean");
  if (!isTime(offer.expiresAt)) problems.push("expiresAt must be epoch milliseconds or null");
  if (offer.kind === "inference") inferenceScopeProblems(offer.scope, problems);
  else if (offer.kind === "weight-supply") weightScopeProblems(offer.scope, problems);
  return problems;
}
function assistanceProblems(value) {
  if (!isObject(value)) return ["connection assistance must be an object"];
  const problems = [];
  if (value.schema !== CONNECTION_ASSISTANCE_SCHEMA) problems.push(`schema must be ${CONNECTION_ASSISTANCE_SCHEMA}`);
  if (typeof value.enabled !== "boolean") problems.push("enabled must be a boolean");
  return problems;
}
function computerProblems(computer) {
  if (!isObject(computer)) return ["computer must be an object"];
  const problems = [];
  if (computer.schema !== COMPUTER_SCHEMA) problems.push(`schema must be ${COMPUTER_SCHEMA}`);
  if (!IDENTITY_BASES.includes(computer.identityBasis)) problems.push(`identityBasis must be one of ${IDENTITY_BASES.join(", ")}`);
  else if (!isComputerId(computer.computerId, computer.identityBasis)) problems.push(`computerId is not a ${computer.identityBasis} identity`);
  const keys = computer.participantIds;
  if (!Array.isArray(keys) || keys.length > LIMITS.participantIds || !keys.every(isParticipantId) || !unique(keys)) {
    problems.push("participantIds must be distinct participant IDs");
  } else if (computer.identityBasis === "signing-key" && !keys.includes(computer.computerId)) {
    problems.push("participantIds must include a signing-key computerId");
  }
  if (!(computer.accountId === null || isAccountId(computer.accountId))) problems.push("accountId must be an account ID or null");
  if (!Array.isArray(computer.connections) || computer.connections.length > LIMITS.connections) problems.push("connections must be an array");
  else {
    computer.connections.forEach((connection, index) => {
      if (!isObject(connection) || !isConnectionId(connection.connectionId)) problems.push(`connections[${index}].connectionId must be a transport session ID`);
      else if (!(connection.participantId === null || Array.isArray(keys) && keys.includes(connection.participantId))) {
        problems.push(`connections[${index}].participantId must be null or one of participantIds`);
      }
    });
    if (!unique(computer.connections.map((connection) => connection?.connectionId))) problems.push("connections must be distinct");
  }
  if (!Array.isArray(computer.offers)) problems.push("offers must be an array");
  else {
    computer.offers.forEach((offer, index) => problems.push(...offerProblems(offer).map((problem) => `offers[${index}].${problem}`)));
    if (!unique(computer.offers.map((offer) => offer?.kind))) problems.push("offers holds at most one offer of each kind");
  }
  if (computer.connectionAssistance !== null) problems.push(...assistanceProblems(computer.connectionAssistance).map((problem) => `connectionAssistance.${problem}`));
  return problems;
}
function partyProblems(party, path) {
  if (!isObject(party)) return [`${path} must be an object`];
  const problems = [];
  if (!(party.computerId === null || isComputerId(party.computerId))) problems.push(`${path}.computerId must be a computer ID or null`);
  if (!(party.participantId === null || isParticipantId(party.participantId))) problems.push(`${path}.participantId must be a participant ID or null`);
  if (party.accountId !== void 0 && !isAccountId(party.accountId)) problems.push(`${path}.accountId must be an account ID when present`);
  if (party.connectionId !== void 0 && !isConnectionId(party.connectionId)) problems.push(`${path}.connectionId must be a transport session ID when present`);
  if (party.computerId === null && party.participantId === null && party.connectionId === void 0) problems.push(`${path} names no computer, key or connection`);
  return problems;
}
function rolesProblems(roles) {
  if (!isObject(roles)) return ["operation roles must be an object"];
  const problems = [];
  if (roles.schema !== OPERATION_ROLES_SCHEMA) problems.push(`schema must be ${OPERATION_ROLES_SCHEMA}`);
  if (!OPERATION_KINDS.includes(roles.operation)) problems.push(`operation must be one of ${OPERATION_KINDS.join(", ")}`);
  if (!isRecordId(roles.operationId)) problems.push("operationId must be a record ID");
  problems.push(...partyProblems(roles.consumer, "consumer"), ...partyProblems(roles.provider, "provider"));
  return problems;
}
var CHECKS = Object.freeze({
  [COMPUTER_SCHEMA]: computerProblems,
  [OFFER_SCHEMA]: offerProblems,
  [CONNECTION_ASSISTANCE_SCHEMA]: assistanceProblems,
  [OPERATION_ROLES_SCHEMA]: rolesProblems
});
function recordProblems(schema, value) {
  const check = CHECKS[schema];
  if (!check) return [`unknown record schema ${String(schema)}`];
  return check(value);
}
var parser = (schema) => (value) => {
  const problems = recordProblems(schema, value);
  if (problems.length) throw new ContractError(schema, problems);
  return structuredClone(value);
};
var parseComputer = parser(COMPUTER_SCHEMA);
var parseOffer = parser(OFFER_SCHEMA);
var parseConnectionAssistance = parser(CONNECTION_ASSISTANCE_SCHEMA);
var parseOperationRoles = parser(OPERATION_ROLES_SCHEMA);
var ADVERTISED_READINESS = Object.freeze({ loading: "preparing", ready: "ready", executing: "ready", stopping: "stopping", failed: "failed" });

// shared/vendor/reploid/mesh/contribution.js
var DEFAULT_REWARD_POLICY = Object.freeze(contribution_rules_default);

// shared/vendor/reploid/mesh/swarm-coordination.js
var SWARM_ROLES = Object.freeze({
  SOLO: "solo",
  PROVIDER: "provider",
  CONSUMER: "consumer",
  DEAD: "dead"
});

// shared/vendor/reploid/artifacts/participant-proofs.js
var DEVICE_HOSTS = Object.freeze(["browser", "native"]);
var PROOF_KEYS = Object.freeze(["schema", "challengeId", "nonce", "accountId", "audience", "participantId", "publicJwk", "host", "signature"]);
var SESSION_BINDING_KEYS = Object.freeze(["schema", "challengeId", "nonce", "accountId", "sessionId", "participantId", "signature"]);
var P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
var P256_HALF_ORDER = P256_ORDER >> 1n;

// shared/vendor/reploid/mesh/partitions/partition-receiver-policy.json
var partition_receiver_policy_default = {
  maxControlBytes: 65536,
  maxCompletedSequences: 2,
  maxRetentionMs: 6e4,
  maxRetainedBytes: 1048576,
  maxUnacknowledgedOutputs: 2
};

// shared/vendor/reploid/settlement/records.js
var STAGE_RECEIPT_SCHEMA = "reploid.stage-receipt/v1";
var OUTPUT_ACKNOWLEDGMENT_SCHEMA = "reploid.output-acknowledgment/v1";
var STAGE_RECEIPT_STATUSES = Object.freeze(["executing", "settled", "failed"]);
var MAX_UNACKNOWLEDGED_OUTPUTS = partition_receiver_policy_default.maxUnacknowledgedOutputs;
if (!Number.isSafeInteger(MAX_UNACKNOWLEDGED_OUTPUTS) || MAX_UNACKNOWLEDGED_OUTPUTS < 0) {
  throw new Error("partition-receiver-policy.json must declare maxUnacknowledgedOutputs as a non-negative integer");
}
var RECEIPT_KEYS = Object.freeze([
  "schema",
  "reservationId",
  "attemptId",
  "routeHash",
  "partitionIndex",
  "participantId",
  "sequence",
  "status",
  "steps",
  "tokens",
  "timing",
  "output",
  "signedAt"
]);
var ACKNOWLEDGMENT_KEYS = Object.freeze(["schema", "reservationId", "attemptId", "routeHash", "requesterId", "count", "chain", "signedAt"]);
var TIMING_KEYS = Object.freeze(["reservedAt", "firstStepAt", "lastStepAt", "closedAt"]);
var OUTPUT_KEYS = Object.freeze(["count", "chain", "done", "stopReason"]);
var BUNDLE_KEYS = Object.freeze(["schema", "reservationId", "attemptId", "identity", "receipts", "acknowledged"]);

// shared/vendor/reploid/settlement/terms.js
var SETTLEMENT_TERMS_SCHEMA = "reploid.settlement-terms/v1";
var SETTLEMENT_ACCEPTANCE_SCHEMA = "reploid.settlement-acceptance/v1";
var SETTLEMENT_STOP_SCHEMA = "reploid.settlement-stop/v1";
var SETTLEMENT_FAULT_SCHEMA = "reploid.settlement-stage-fault/v1";
var TERMS_KEYS = Object.freeze([
  "schema",
  "reservationId",
  "attemptId",
  "routeHash",
  "requesterId",
  "policyDigest",
  "unit",
  "creditsPerOutputToken",
  "maxOutputTokens",
  "maximum",
  "shares",
  "unfinishedTerms",
  "maxUnacknowledgedOutputs",
  "notBefore",
  "deadline",
  "releaseWindowMs",
  "signedAt"
]);
var TERMS_KEYS_BEFORE_K = Object.freeze(TERMS_KEYS.filter((key) => key !== "maxUnacknowledgedOutputs"));
var TERMS_KEYS_WITH_ACCOUNT = Object.freeze([...TERMS_KEYS, "debitAccount"]);
var ACCEPTANCE_KEYS = Object.freeze(["schema", "termsDigest", "reservationId", "attemptId", "participantId", "partitionIndex", "signedAt"]);
var ACCEPTANCE_KEYS_WITH_ACCOUNT = Object.freeze([...ACCEPTANCE_KEYS, "payoutAccount"]);
var STOP_KEYS = Object.freeze(["schema", "reservationId", "attemptId", "requesterId", "acknowledged", "signedAt"]);
var FAULT_KEYS = Object.freeze(["schema", "reservationId", "attemptId", "routeHash", "partitionIndex", "participantId", "signedAt"]);

// shared/vendor/reploid/settlement/charge.js
var coded = (code) => (message) => Object.assign(new Error(message), { code });
var settlementRefusal = coded("OPERATION_RESULT_INVALID");
var invalid = coded("OPERATION_REQUEST_INVALID");
var MESH_OPERATION_SETTLEMENT_RECORD_SCHEMAS = Object.freeze([
  SETTLEMENT_TERMS_SCHEMA,
  OUTPUT_ACKNOWLEDGMENT_SCHEMA,
  SETTLEMENT_ACCEPTANCE_SCHEMA,
  STAGE_RECEIPT_SCHEMA,
  SETTLEMENT_FAULT_SCHEMA,
  SETTLEMENT_STOP_SCHEMA
]);

// shared/vendor/reploid/transport/capability-directory-wire.js
var CAPABILITY_DIRECTORY_MESSAGE = "reploid:capability-directory";

// shared/vendor/reploid/transport/introductions.js
var INTRODUCTION_CONTACT = "reploid:introduction-contact";
var INTRODUCTION_SIGNAL = "reploid:introduction-signal";

// shared/vendor/reploid/transport/owner-pairing.js
var OWNER_PAIRING_REQUEST = "reploid:owner-pairing-request";
var OWNER_PAIRING_RESULT = "reploid:owner-pairing-result";

// shared/vendor/reploid/transport/circle-join.js
var CIRCLE_JOIN_REQUEST = "reploid:circle-join-request";
var CIRCLE_JOIN_RESULT = "reploid:circle-join-result";

// shared/vendor/reploid/transport/connection-diagnostic.js
var CONNECTION_ECHO_REQUEST = "reploid:connection-echo-request";
var CONNECTION_ECHO_RECEIVED = "reploid:connection-echo-received";
var CONNECTION_ECHO_REPLY = "reploid:connection-echo-reply";

// shared/vendor/reploid/transport/message-types.js
var MESH_OPERATION_REQUEST = "reploid:mesh-operation-request";
var MESH_OPERATION_RESULT = "reploid:mesh-operation-result";
var MESH_OPERATION_CANCEL = "reploid:mesh-operation-cancel";
var MESH_OPERATION_RECEIPT = "reploid:mesh-operation-receipt";
var APPLICATION_MESSAGE_TYPES = Object.freeze([
  "sync-request",
  "sync-response",
  "goal-update",
  "reflection-share",
  "artifact-announce",
  "artifact-request",
  "artifact-chunk",
  "artifact-ack",
  "reploid:peer-advertisement",
  "reploid:identity-challenge",
  "reploid:identity-proof",
  "reploid:generation-admit",
  "reploid:generation-admitted",
  // Delivery protocol 1: a provider acknowledges a request frame on arrival (see mesh/request-delivery.js).
  "reploid:request-received",
  "reploid:generation-request",
  "reploid:generation-update",
  "reploid:generation-result",
  "reploid:generation-error",
  "reploid:generation-cancel",
  "reploid:generation-recover",
  "reploid:generation-recovery",
  "reploid:receipt",
  "reploid:target-score-request",
  "reploid:target-score-result",
  MESH_OPERATION_REQUEST,
  MESH_OPERATION_RESULT,
  MESH_OPERATION_CANCEL,
  MESH_OPERATION_RECEIPT,
  "reploid:web-offer",
  "reploid:web-request",
  "reploid:web-response",
  "reploid:web-cancel",
  "reploid:tool-offer",
  "reploid:tool-offer-ack",
  "reploid:custody-request",
  "reploid:custody-response",
  "reploid:custody-offer",
  // Weight supply (artifacts/custody/exchange.js): a consumer's demand announcement and its signed delivery confirmation.
  "reploid:custody-demand",
  "reploid:custody-delivered",
  "ping",
  "pong",
  "raft:request-vote",
  "raft:request-vote-response",
  "raft:append-entries",
  "raft:append-entries-response",
  "raft:client-request",
  "raft:client-response",
  "fl:hello",
  "fl:round-start",
  "fl:update",
  "fl:round-commit",
  "fl:round-failed"
]);
var RTC_MESSAGE_TYPES = Object.freeze([
  ...APPLICATION_MESSAGE_TYPES,
  INTRODUCTION_CONTACT,
  INTRODUCTION_SIGNAL,
  CAPABILITY_DIRECTORY_MESSAGE,
  OWNER_PAIRING_REQUEST,
  OWNER_PAIRING_RESULT,
  CIRCLE_JOIN_REQUEST,
  CIRCLE_JOIN_RESULT,
  CONNECTION_ECHO_REQUEST,
  CONNECTION_ECHO_RECEIVED,
  CONNECTION_ECHO_REPLY
]);
var ROOM_MESSAGE_TYPES = Object.freeze([...APPLICATION_MESSAGE_TYPES, "peer-announce", "peer-leave"]);

// shared/vendor/reploid/mesh/operation-envelope.js
var MESH_OPERATIONS = Object.freeze({
  generate: Object.freeze({ costUnit: "output-token", orderedSplit: true }),
  scoreTargetSequence: Object.freeze({ costUnit: "scored-target-sequence", orderedSplit: false }),
  scoreChoices: Object.freeze({ costUnit: "scored-choice-set", orderedSplit: false }),
  embed: Object.freeze({ costUnit: "embedding", orderedSplit: false })
});
var MESH_OPERATION_ERROR_CODES = Object.freeze({
  UNKNOWN_OPERATION: "UNKNOWN_OPERATION",
  UNSUPPORTED_OPERATION: "UNSUPPORTED_OPERATION",
  OPERATION_OFFER_MISMATCH: "OPERATION_OFFER_MISMATCH",
  OPERATION_GRANT_REVOKED: "OPERATION_GRANT_REVOKED",
  OPERATION_REQUEST_INVALID: "OPERATION_REQUEST_INVALID",
  OPERATION_RESULT_INVALID: "OPERATION_RESULT_INVALID",
  /** The provider's host declined the requester or the request (owner pairing, readiness, closing). */
  OPERATION_REFUSED: "OPERATION_REFUSED",
  /** The provider already runs as many operations as it allows. */
  OPERATION_BUSY: "OPERATION_BUSY"
});
var SPLIT_ROUTES = Object.freeze(["split", "split-local-edges"]);
var WHOLE_MODEL_EXECUTION = Object.freeze({ protection: "plaintext", route: "remote" });

// shared/vendor/reploid/artifacts/generation-terminal.js
var GENERATION_TERMINAL_SCHEMAS = Object.freeze(["reploid.generation-terminal/v1", "reploid.generation-terminal/v2"]);

// shared/vendor/reploid/mesh/generation-settings.js
var GENERATION_SETTINGS_SCHEMA = "reploid.generation-settings/v1";
var GENERATION_SETTINGS_CAPABILITY = Object.freeze({
  schema: GENERATION_SETTINGS_SCHEMA,
  maxOutputTokens: false,
  tools: false,
  outputSchema: false,
  thinking: false
});

// shared/vendor/reploid/mesh/peer-generation.js
var GENERATION_PHASES = Object.freeze(["preparing", "thinking", "writing"]);

// shared/vendor/reploid/mesh/gpu-signature.policy.json
var gpu_signature_policy_default = {
  schema: "reploid.gpu-order-signature/v1",
  profile: "atomic-finish-order-v1",
  workgroups: 64,
  lanes: 32,
  iterations: 128,
  trials: 16,
  seeds: [305419896, 2654435769],
  dataWords: 4096,
  timeoutMs: 5e3
};

// shared/vendor/reploid/mesh/gpu-signature-shader.js
var gpuSignatureShader = `
@group(0) @binding(0) var<uniform> params: vec4u;
@group(0) @binding(1) var<storage, read> data: array<u32>;
@group(0) @binding(2) var<storage, read_write> result: array<atomic<u32>>;
var<workgroup> laneValues: array<u32, ${gpu_signature_policy_default.lanes}>;
@compute @workgroup_size(${gpu_signature_policy_default.lanes})
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  var value = params.x ^ (group.x * 747796405u) ^ lane;
  for (var i = 0u; i < ${gpu_signature_policy_default.iterations}u; i++) {
    value = value * 1664525u + 1013904223u;
    if (params.y == 1u) { value = value ^ data[value & ${gpu_signature_policy_default.dataWords - 1}u]; }
    value = value ^ (value >> 16u);
  }
  laneValues[lane] = value;
  workgroupBarrier();
  if (lane == 0u) {
    var checksum = 0u;
    for (var i = 0u; i < ${gpu_signature_policy_default.lanes}u; i++) { checksum = checksum ^ laneValues[i]; }
    let ticket = atomicAdd(&result[0], 1u);
    atomicStore(&result[1u + group.x], ticket);
    atomicStore(&result[1u + ${gpu_signature_policy_default.workgroups}u + group.x], checksum);
  }
}`;

// shared/vendor/reploid/transport/partition-data-channel.js
var encoder2 = new TextEncoder();
var decoder = new TextDecoder();

// shared/vendor/reploid/mesh/partitions/partition-generation-request.js
var TEXT_GENERATION_CAPABILITY = Object.freeze({ schema: "reploid.text-generation/v1", usage: "raw-model-tokens/v1" });

// shared/vendor/reploid/mesh/partitions/partition-attempt-queue-policy.json
var partition_attempt_queue_policy_default = {
  schema: "reploid.partition-attempt-queue-policy/v1",
  maxQueuedAttempts: 4,
  maxQueuedPerRequester: 2,
  maxQueueWaitMs: 3e5
};

// shared/vendor/reploid/mesh/partitions/partition-attempt-queue.js
var ATTEMPT_QUEUE_POLICY_SCHEMA = "reploid.partition-attempt-queue-policy/v1";
var POLICY_KEYS = Object.freeze(["schema", "maxQueuedAttempts", "maxQueuedPerRequester", "maxQueueWaitMs"]);
var positive = (value) => Number.isSafeInteger(value) && value > 0;
function validateAttemptQueuePolicy(policy) {
  const keys = policy && typeof policy === "object" && !Array.isArray(policy) ? Object.keys(policy) : [];
  assertPartition(
    keys.length === POLICY_KEYS.length && POLICY_KEYS.every((key) => keys.includes(key)) && policy.schema === ATTEMPT_QUEUE_POLICY_SCHEMA && ["maxQueuedAttempts", "maxQueuedPerRequester", "maxQueueWaitMs"].every((key) => positive(policy[key])) && policy.maxQueuedPerRequester <= policy.maxQueuedAttempts && policy.maxQueueWaitMs <= 2147483647,
    `Explicit ${ATTEMPT_QUEUE_POLICY_SCHEMA} required: ${POLICY_KEYS.join(", ")}`
  );
  return Object.freeze({ ...policy });
}
var ATTEMPT_QUEUE_POLICY = validateAttemptQueuePolicy(partition_attempt_queue_policy_default);

// shared/vendor/reploid/mesh/partitions/partition-route-envelope-policy.json
var partition_route_envelope_policy_default = {
  schema: "reploid.route-envelope-policy/v1",
  undeclaredRoutes: "existing-limits",
  routes: [
    {
      modelIdentity: "sha256:548e65597f85e190d6f0edf38c63569b872a61696c28ec95dce031f913e953db",
      planId: "sha256:7a4ce534baee0945e47adf13bb3bad017038eebb83b509e9d68b1fe01c76a1bf",
      evidence: "artifacts/placement-c-envelope-20261015/README.md",
      cells: [
        { maxConcurrency: 1, maxPromptTokens: 512, maxAnswerTokens: 255 },
        { maxConcurrency: 1, maxPromptTokens: 1024, maxAnswerTokens: 63 },
        { maxConcurrency: 2, maxPromptTokens: 512, maxAnswerTokens: 255 }
      ]
    }
  ]
};

// shared/vendor/reploid/mesh/partitions/partition-route-envelope.js
var ROUTE_ENVELOPE_POLICY_SCHEMA = "reploid.route-envelope-policy/v1";
var digest = (value) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
var positive2 = (value) => Number.isSafeInteger(value) && value > 0;
var exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
function validateRouteEnvelopePolicy(policy) {
  assertPartition(
    exact(policy, ["schema", "undeclaredRoutes", "routes"]) && policy.schema === ROUTE_ENVELOPE_POLICY_SCHEMA && ["existing-limits", "refuse"].includes(policy.undeclaredRoutes) && Array.isArray(policy.routes),
    `Explicit ${ROUTE_ENVELOPE_POLICY_SCHEMA} required: schema, undeclaredRoutes, routes`
  );
  const seen = /* @__PURE__ */ new Set();
  for (const entry of policy.routes) {
    assertPartition(
      exact(entry, ["modelIdentity", "planId", "evidence", "cells"]) && digest(entry.modelIdentity) && digest(entry.planId) && typeof entry.evidence === "string" && entry.evidence.length > 0 && Array.isArray(entry.cells) && entry.cells.length > 0 && entry.cells.every((cell) => exact(cell, ["maxConcurrency", "maxPromptTokens", "maxAnswerTokens"]) && positive2(cell.maxConcurrency) && positive2(cell.maxPromptTokens) && positive2(cell.maxAnswerTokens)),
      "Invalid route envelope entry"
    );
    const key = entry.modelIdentity + "/" + entry.planId;
    assertPartition(!seen.has(key), "Duplicate route envelope entry");
    seen.add(key);
  }
  return Object.freeze(structuredClone(policy));
}
var ROUTE_ENVELOPE_POLICY = validateRouteEnvelopePolicy(partition_route_envelope_policy_default);

// shared/vendor/reploid/mesh/partitions/partition-summary.js
var STAGE_RUNTIME_KEYS = Object.freeze([
  "executionMs",
  "inputUploadMs",
  "encodeMs",
  "submitWaitMs",
  "activationReadbackMs",
  "logitsMs",
  "gpuKernelsMs",
  "logitsReadbackMs",
  "samplingMs"
]);
var TRANSPORT_KEYS = Object.freeze(["authorizationMs", "readyWaitMs", "payloadUploadMs", "responseWaitMs", "acceptanceMs", "totalMs"]);

// shared/vendor/reploid/mesh/partitions/partition-entry.js
var ATTEMPT_STATES = Object.freeze(["queued", "executing"]);

// shared/vendor/reploid/config/transport-defaults.json
var transport_defaults_default = {
  DEFAULT_SIGNAL_POLL_TIMEOUT_MS: 5e3,
  DEFAULT_SIGNAL_FAILURE_THRESHOLD: 3,
  DEFAULT_SIGNAL_POLL_BACKOFF_BASE_MS: 1e3,
  DEFAULT_SIGNAL_POLL_BACKOFF_MAX_MS: 3e4,
  pollIntervalMs: 1e3
};

// shared/vendor/reploid/transport/signaling.js
var SIGNAL_TYPES = Object.freeze({
  OFFER: "offer",
  ANSWER: "answer",
  ICE_CANDIDATE: "ice-candidate",
  CLOSE: "close",
  PING: "ping"
});
var DEFAULT_SIGNAL_POLL_TIMEOUT_MS = transport_defaults_default.DEFAULT_SIGNAL_POLL_TIMEOUT_MS;
var DEFAULT_SIGNAL_FAILURE_THRESHOLD = transport_defaults_default.DEFAULT_SIGNAL_FAILURE_THRESHOLD;
var DEFAULT_SIGNAL_POLL_BACKOFF_BASE_MS = transport_defaults_default.DEFAULT_SIGNAL_POLL_BACKOFF_BASE_MS;
var DEFAULT_SIGNAL_POLL_BACKOFF_MAX_MS = transport_defaults_default.DEFAULT_SIGNAL_POLL_BACKOFF_MAX_MS;

// shared/vendor/reploid/transport/assignment.js
var P2P_TRANSPORT_STATES = Object.freeze({
  IDLE: "idle",
  CONNECTING: "connecting",
  CONNECTED: "connected",
  CLOSING: "closing",
  CLOSED: "closed",
  FAILED: "failed"
});

// shared/vendor/reploid/mesh/partitions/partition-route-ranking.js
var POLICY_GROUPS = Object.freeze({
  prices: ["latencyPerMs", "queueingPerMs", "transferPerMs", "preparationPerMs", "refundPerFailure", "retryPerFailure"],
  unknown: ["prefillMsPerToken", "decodeMsPerToken", "transferMsPerToken", "openingMs", "maxObservationAgeMs"],
  readiness: ["priorAttempts", "priorRefusals"],
  failure: ["priorAttempts", "priorFailures"],
  reserve: ["spareSlots", "perMissingSlot"]
});
var COMPONENTS = Object.freeze(["latency", "queueing", "transfer", "preparation", "readiness", "failure", "reserve"]);

// shared/vendor/reploid/mesh/partitions/partition-preparation-progress.js
var STATUSES = Object.freeze(["preparing", "prepared", "cancelling", "cancelled", "timed-out", "failed"]);

// self/shared/change-passport/contract.js
var CHANGE_PASSPORT_SCHEMA = "change.passport/v1";
var CHANGE_PASSPORT_EVENT_SCHEMA = "change.passport-event/v1";
var CHANGE_PASSPORT_EXPORT_SCHEMA = "change.passport-export/v1";
var CHANGE_CLASSES = Object.freeze([
  "model",
  "prompt",
  "agent_tool",
  "agent_policy",
  "agent_configuration",
  "source_patch"
]);
var CHANGE_PASSPORT_EVENT_TYPES = Object.freeze([
  "passport.created",
  "proposal.recorded",
  "evidence.admitted",
  "evidence.excluded",
  "evidence.frozen",
  "evidence.invalidated",
  "objection.recorded",
  "evaluation.recorded",
  "review.recorded",
  "decision.recorded",
  "effect.requested",
  "effect.recorded",
  "outcome.recorded",
  "trigger.declared",
  "trigger.observed",
  "decision.reopened",
  "decision.revoked",
  "rollback.requested",
  "rollback.recorded",
  "passport.superseded"
]);
var EVENT_TYPE_SET = new Set(CHANGE_PASSPORT_EVENT_TYPES);
var HASH_PATTERN = /^sha256:[a-f0-9]{64}$/;
var SAFE_ID_PATTERN = /^[a-zA-Z0-9._:@/+~-]+$/;
var isObject2 = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
var cloneJson = (value) => JSON.parse(JSON.stringify(value));
var canonicalChangePassportJson = (value) => {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Change Passport contains a non-finite number");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalChangePassportJson).join(",")}]`;
  }
  if (isObject2(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalChangePassportJson(value[key])}`).join(",")}}`;
  }
  throw new Error(`Change Passport contains unsupported ${typeof value}`);
};
async function hashChangePassportValue(value, cryptoApi = globalThis.crypto) {
  if (!cryptoApi?.subtle) throw new Error("SHA-256 is unavailable");
  const digest2 = await cryptoApi.subtle.digest(
    "SHA-256",
    encodeBytes(canonicalChangePassportJson(value))
  );
  return `sha256:${Array.from(new Uint8Array(digest2)).map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
var requiredText = (value, label, max = 4e3) => {
  const normalized = String(value ?? "").trim();
  if (!normalized) throw new Error(`${label} is required`);
  if (normalized.length > max) throw new Error(`${label} exceeds ${max} characters`);
  return normalized;
};
var optionalText = (value, max = 4e3) => {
  const normalized = String(value ?? "").trim();
  if (!normalized) return null;
  if (normalized.length > max) throw new Error(`text exceeds ${max} characters`);
  return normalized;
};
var requiredId = (value, label) => {
  const normalized = requiredText(value, label, 500);
  if (!SAFE_ID_PATTERN.test(normalized)) {
    throw new Error(`${label} contains unsupported characters`);
  }
  return normalized;
};
var requiredHash = (value, label) => {
  const normalized = requiredText(value, label, 80).toLowerCase();
  if (!HASH_PATTERN.test(normalized)) throw new Error(`${label} must be a SHA-256 identity`);
  return normalized;
};
var optionalHash = (value, label) => value === void 0 || value === null || value === "" ? null : requiredHash(value, label);
var requiredTimestamp = (value, label) => {
  const normalized = requiredText(value, label, 64);
  if (!Number.isFinite(Date.parse(normalized))) throw new Error(`${label} must be an ISO timestamp`);
  return normalized;
};
var stringArray = (value, label, { allowEmpty = true } = {}) => {
  if (!Array.isArray(value) || !allowEmpty && value.length === 0) {
    throw new Error(`${label} must be ${allowEmpty ? "an" : "a non-empty"} array`);
  }
  return [...new Set(value.map((entry, index) => requiredText(entry, `${label}[${index}]`, 1e3)))];
};
var normalizeActor = (actor = {}) => ({
  authorityId: requiredId(actor.authorityId, "actor.authorityId"),
  organizationId: requiredId(actor.organizationId, "actor.organizationId"),
  role: requiredId(actor.role, "actor.role"),
  authentication: {
    kind: requiredId(actor.authentication?.kind || "identity_signature", "actor.authentication.kind"),
    subject: optionalText(actor.authentication?.subject, 1e3),
    contextHash: optionalHash(actor.authentication?.contextHash, "actor.authentication.contextHash")
  }
});
var normalizeRepository = (repository = {}) => ({
  provider: requiredId(repository.provider || "github", "proposal.repository.provider"),
  owner: requiredId(repository.owner, "proposal.repository.owner"),
  name: requiredId(repository.name, "proposal.repository.name"),
  repositoryId: requiredId(repository.repositoryId, "proposal.repository.repositoryId"),
  installationId: Number.isInteger(Number(repository.installationId)) ? Number(repository.installationId) : null,
  defaultBranch: requiredId(repository.defaultBranch || "main", "proposal.repository.defaultBranch"),
  visibility: ["public", "private", "internal"].includes(repository.visibility) ? repository.visibility : "private"
});
var normalizeProposal = (proposal = {}) => ({
  proposalId: requiredId(proposal.proposalId, "proposal.proposalId"),
  title: requiredText(proposal.title, "proposal.title", 500),
  summary: requiredText(proposal.summary, "proposal.summary", 4e3),
  repository: normalizeRepository(proposal.repository),
  pullRequestNumber: Number.isInteger(Number(proposal.pullRequestNumber)) ? Number(proposal.pullRequestNumber) : null,
  baseRevision: requiredText(proposal.baseRevision, "proposal.baseRevision", 160),
  candidateRevision: requiredText(proposal.candidateRevision, "proposal.candidateRevision", 160),
  baselineHash: requiredHash(proposal.baselineHash, "proposal.baselineHash"),
  candidateHash: requiredHash(proposal.candidateHash, "proposal.candidateHash"),
  manifestHash: requiredHash(proposal.manifestHash, "proposal.manifestHash"),
  target: {
    kind: requiredId(proposal.target?.kind, "proposal.target.kind"),
    targetId: requiredId(proposal.target?.targetId, "proposal.target.targetId"),
    environment: requiredId(proposal.target?.environment, "proposal.target.environment")
  },
  proposerAuthorityId: requiredId(proposal.proposerAuthorityId, "proposal.proposerAuthorityId")
});
var normalizeEvaluator = (evaluator = {}) => ({
  evaluatorId: requiredId(evaluator.evaluatorId, "evaluator.evaluatorId"),
  authorityId: requiredId(evaluator.authorityId, "evaluator.authorityId"),
  version: requiredText(evaluator.version, "evaluator.version", 160),
  evaluatorHash: requiredHash(evaluator.evaluatorHash, "evaluator.evaluatorHash"),
  suiteHash: requiredHash(evaluator.suiteHash, "evaluator.suiteHash"),
  contractHash: requiredHash(evaluator.contractHash, "evaluator.contractHash"),
  frozenBeforeCandidate: evaluator.frozenBeforeCandidate === true
});
var normalizeRollback = (rollback = {}) => ({
  kind: requiredId(rollback.kind, "rollback.kind"),
  targetId: requiredId(rollback.targetId, "rollback.targetId"),
  revision: requiredText(rollback.revision, "rollback.revision", 160),
  artifactHash: requiredHash(rollback.artifactHash, "rollback.artifactHash"),
  authorityId: requiredId(rollback.authorityId, "rollback.authorityId")
});
var normalizeBudget = (budget = {}) => {
  const normalized = {
    calls: Number(budget.calls),
    elapsedMilliseconds: Number(budget.elapsedMilliseconds),
    costAmount: Number(budget.costAmount),
    costUnit: requiredText(budget.costUnit, "budget.costUnit", 80)
  };
  for (const [key, value] of Object.entries(normalized)) {
    if (key === "costUnit") continue;
    if (!Number.isFinite(value) || value < 0) throw new Error(`budget.${key} must be non-negative`);
  }
  return normalized;
};
function normalizeChangePassportStart(input = {}) {
  const changeClass = requiredId(input.changeClass, "changeClass");
  if (!CHANGE_CLASSES.includes(changeClass)) throw new Error("changeClass is unsupported");
  const evidenceCutoff = requiredTimestamp(input.evidenceCutoff, "evidenceCutoff");
  const createdAt = requiredTimestamp(input.createdAt, "createdAt");
  if (Date.parse(evidenceCutoff) > Date.parse(createdAt)) {
    throw new Error("evidenceCutoff cannot be after createdAt");
  }
  const policy = cloneJson(input.policy || {});
  policy.schema = requiredText(policy.schema, "policy.schema", 120);
  policy.policyId = requiredId(policy.policyId, "policy.policyId");
  policy.version = requiredText(policy.version, "policy.version", 120);
  policy.policyHash = requiredHash(policy.policyHash, "policy.policyHash");
  const proposal = normalizeProposal(input.proposal);
  const evaluator = normalizeEvaluator(input.evaluator);
  if (proposal.proposerAuthorityId === evaluator.authorityId) {
    throw new Error("proposer and evaluator authority must be distinct");
  }
  return {
    passportId: requiredId(input.passportId, "passportId"),
    organizationId: requiredId(input.organizationId, "organizationId"),
    changeClass,
    proposal,
    policy,
    evaluator,
    budget: normalizeBudget(input.budget),
    rollback: normalizeRollback(input.rollback),
    evidenceCutoff,
    createdAt,
    sourceEpisode: input.sourceEpisode ? {
      schema: requiredText(input.sourceEpisode.schema, "sourceEpisode.schema", 120),
      episodeId: requiredId(input.sourceEpisode.episodeId, "sourceEpisode.episodeId"),
      projectionHash: requiredHash(input.sourceEpisode.projectionHash, "sourceEpisode.projectionHash")
    } : null
  };
}
var normalizeEvidencePayload = (payload = {}, excluded = false) => ({
  evidenceId: requiredId(payload.evidenceId, "evidence.evidenceId"),
  kind: requiredId(payload.kind, "evidence.kind"),
  digest: requiredHash(payload.digest, "evidence.digest"),
  source: requiredText(payload.source, "evidence.source", 1e3),
  uri: optionalText(payload.uri, 2e3),
  summary: requiredText(payload.summary, "evidence.summary", 4e3),
  observedAt: requiredTimestamp(payload.observedAt, "evidence.observedAt"),
  custody: {
    mode: requiredId(payload.custody?.mode || "reference_only", "evidence.custody.mode"),
    accessRequired: payload.custody?.accessRequired !== false,
    retention: requiredText(payload.custody?.retention || "source_owned", "evidence.custody.retention", 500)
  },
  reason: excluded ? requiredText(payload.reason, "evidence.reason", 2e3) : null
});
var normalizeTrigger = (payload = {}, observed = false) => ({
  ruleId: requiredId(payload.ruleId, "trigger.ruleId"),
  sourceKind: requiredId(payload.sourceKind, "trigger.sourceKind"),
  observationKind: requiredId(payload.observationKind, "trigger.observationKind"),
  targetId: requiredId(payload.targetId, "trigger.targetId"),
  action: requiredId(payload.action, "trigger.action"),
  condition: isObject2(payload.condition) ? cloneJson(payload.condition) : !observed && isObject2(payload.match) ? cloneJson(payload.match) : {},
  sensorAuthorityId: requiredId(payload.sensorAuthorityId, "trigger.sensorAuthorityId"),
  observationHash: observed ? requiredHash(payload.observationHash, "trigger.observationHash") : optionalHash(payload.observationHash, "trigger.observationHash"),
  observedAt: observed ? requiredTimestamp(payload.observedAt, "trigger.observedAt") : null,
  freshnessMilliseconds: Number.isFinite(Number(payload.freshnessMilliseconds)) ? Number(payload.freshnessMilliseconds) : null,
  deduplicationKey: observed ? requiredId(payload.deduplicationKey, "trigger.deduplicationKey") : null
});
function normalizeChangePassportEventPayload(type, payload = {}) {
  switch (type) {
    case "passport.created":
      return normalizeChangePassportStart(payload);
    case "proposal.recorded":
      return normalizeProposal(payload);
    case "evidence.admitted":
      return normalizeEvidencePayload(payload, false);
    case "evidence.excluded":
      return normalizeEvidencePayload(payload, true);
    case "evidence.frozen":
      return {
        manifestHash: requiredHash(payload.manifestHash, "evidence.manifestHash"),
        evidenceIds: stringArray(payload.evidenceIds, "evidence.evidenceIds", { allowEmpty: false }).sort(),
        cutoff: requiredTimestamp(payload.cutoff, "evidence.cutoff")
      };
    case "evidence.invalidated":
      return {
        evidenceId: requiredId(payload.evidenceId, "evidence.evidenceId"),
        reason: requiredText(payload.reason, "evidence.reason", 2e3),
        invalidationHash: requiredHash(payload.invalidationHash, "evidence.invalidationHash")
      };
    case "objection.recorded":
      return {
        objectionId: requiredId(payload.objectionId, "objection.objectionId"),
        statement: requiredText(payload.statement, "objection.statement", 4e3),
        evidenceIds: stringArray(payload.evidenceIds || [], "objection.evidenceIds"),
        severity: ["blocking", "non_blocking"].includes(payload.severity) ? payload.severity : "blocking",
        resolution: null
      };
    case "evaluation.recorded":
      return {
        evaluationId: requiredId(payload.evaluationId, "evaluation.evaluationId"),
        evaluatorId: requiredId(payload.evaluatorId, "evaluation.evaluatorId"),
        evaluatorAuthorityId: requiredId(payload.evaluatorAuthorityId, "evaluation.evaluatorAuthorityId"),
        evaluatorHash: requiredHash(payload.evaluatorHash, "evaluation.evaluatorHash"),
        suiteHash: requiredHash(payload.suiteHash, "evaluation.suiteHash"),
        contractHash: requiredHash(payload.contractHash, "evaluation.contractHash"),
        baselineHash: requiredHash(payload.baselineHash, "evaluation.baselineHash"),
        candidateHash: requiredHash(payload.candidateHash, "evaluation.candidateHash"),
        evidenceManifestHash: requiredHash(payload.evidenceManifestHash, "evaluation.evidenceManifestHash"),
        conclusion: ["pass", "fail", "inconclusive"].includes(payload.conclusion) ? payload.conclusion : (() => {
          throw new Error("evaluation.conclusion is invalid");
        })(),
        metrics: Array.isArray(payload.metrics) ? cloneJson(payload.metrics) : [],
        limitations: stringArray(payload.limitations || [], "evaluation.limitations"),
        observedAt: requiredTimestamp(payload.observedAt, "evaluation.observedAt")
      };
    case "review.recorded":
      return {
        reviewId: requiredId(payload.reviewId, "review.reviewId"),
        verdict: ["approve", "reject", "contest", "unresolved", "request_evidence"].includes(payload.verdict) ? payload.verdict : (() => {
          throw new Error("review.verdict is invalid");
        })(),
        rationale: requiredText(payload.rationale, "review.rationale", 4e3),
        resolvesObjectionIds: stringArray(payload.resolvesObjectionIds || [], "review.resolvesObjectionIds"),
        evidenceIds: stringArray(payload.evidenceIds || [], "review.evidenceIds")
      };
    case "decision.recorded":
      return {
        decisionId: requiredId(payload.decisionId, "decision.decisionId"),
        state: ["approved", "rejected", "unresolved"].includes(payload.state) ? payload.state : (() => {
          throw new Error("decision.state is invalid");
        })(),
        policyHash: requiredHash(payload.policyHash, "decision.policyHash"),
        evaluationIds: stringArray(payload.evaluationIds, "decision.evaluationIds", { allowEmpty: false }).sort(),
        reviewIds: stringArray(payload.reviewIds, "decision.reviewIds", { allowEmpty: false }).sort(),
        rationale: requiredText(payload.rationale, "decision.rationale", 4e3)
      };
    case "effect.requested":
      return {
        effectId: requiredId(payload.effectId, "effect.effectId"),
        kind: requiredId(payload.kind, "effect.kind"),
        targetId: requiredId(payload.targetId, "effect.targetId"),
        candidateHash: requiredHash(payload.candidateHash, "effect.candidateHash"),
        decisionEventHash: requiredHash(payload.decisionEventHash, "effect.decisionEventHash"),
        idempotencyKey: requiredId(payload.idempotencyKey, "effect.idempotencyKey")
      };
    case "effect.recorded":
      return {
        effectId: requiredId(payload.effectId, "effect.effectId"),
        status: ["applied", "failed"].includes(payload.status) ? payload.status : (() => {
          throw new Error("effect.status is invalid");
        })(),
        targetId: requiredId(payload.targetId, "effect.targetId"),
        candidateHash: requiredHash(payload.candidateHash, "effect.candidateHash"),
        externalReference: requiredText(payload.externalReference, "effect.externalReference", 2e3),
        observedAt: requiredTimestamp(payload.observedAt, "effect.observedAt"),
        failureReason: payload.status === "failed" ? requiredText(payload.failureReason, "effect.failureReason", 2e3) : null
      };
    case "outcome.recorded":
      return {
        outcomeId: requiredId(payload.outcomeId, "outcome.outcomeId"),
        effectId: requiredId(payload.effectId, "outcome.effectId"),
        observationHash: requiredHash(payload.observationHash, "outcome.observationHash"),
        source: requiredText(payload.source, "outcome.source", 1e3),
        status: requiredId(payload.status, "outcome.status"),
        summary: requiredText(payload.summary, "outcome.summary", 4e3),
        observedAt: requiredTimestamp(payload.observedAt, "outcome.observedAt")
      };
    case "trigger.declared":
      return normalizeTrigger(payload, false);
    case "trigger.observed":
      return normalizeTrigger(payload, true);
    case "decision.reopened":
      return {
        reopeningId: requiredId(payload.reopeningId, "reopening.reopeningId"),
        ruleId: requiredId(payload.ruleId, "reopening.ruleId"),
        triggerEventHash: requiredHash(payload.triggerEventHash, "reopening.triggerEventHash"),
        requestedAction: requiredId(payload.requestedAction, "reopening.requestedAction"),
        reason: requiredText(payload.reason, "reopening.reason", 4e3)
      };
    case "decision.revoked":
      return {
        revocationId: requiredId(payload.revocationId, "revocation.revocationId"),
        reason: requiredText(payload.reason, "revocation.reason", 4e3),
        basisEventHashes: stringArray(payload.basisEventHashes, "revocation.basisEventHashes", { allowEmpty: false }).map((hash, index) => requiredHash(hash, `revocation.basisEventHashes[${index}]`)).sort()
      };
    case "rollback.requested":
      return {
        rollbackId: requiredId(payload.rollbackId, "rollback.rollbackId"),
        effectId: requiredId(payload.effectId, "rollback.effectId"),
        rollbackArtifactHash: requiredHash(payload.rollbackArtifactHash, "rollback.rollbackArtifactHash"),
        targetId: requiredId(payload.targetId, "rollback.targetId"),
        idempotencyKey: requiredId(payload.idempotencyKey, "rollback.idempotencyKey"),
        authorityId: requiredId(payload.authorityId, "rollback.authorityId"),
        reason: requiredText(payload.reason, "rollback.reason", 4e3)
      };
    case "rollback.recorded":
      return {
        rollbackId: requiredId(payload.rollbackId, "rollback.rollbackId"),
        status: ["started", "succeeded", "failed"].includes(payload.status) ? payload.status : (() => {
          throw new Error("rollback.status is invalid");
        })(),
        externalReference: requiredText(payload.externalReference, "rollback.externalReference", 2e3),
        observedAt: requiredTimestamp(payload.observedAt, "rollback.observedAt"),
        failureReason: payload.status === "failed" ? requiredText(payload.failureReason, "rollback.failureReason", 2e3) : null
      };
    case "passport.superseded":
      return {
        successorPassportId: requiredId(payload.successorPassportId, "passport.successorPassportId"),
        reason: requiredText(payload.reason, "passport.reason", 4e3)
      };
    default:
      throw new Error(`Unsupported Change Passport event type: ${type}`);
  }
}
var eventHashInput = (event) => {
  const unsigned = cloneJson(event);
  delete unsigned.eventHash;
  delete unsigned.signature;
  return unsigned;
};
var eventByHash = (events, hash) => events.find((event) => event.eventHash === hash) || null;
function validateChangePassportTransition(events = [], type, payload, actor = {}) {
  if (!EVENT_TYPE_SET.has(type)) throw new Error(`Unsupported Change Passport event type: ${type}`);
  const normalizedActor = normalizeActor(actor);
  const normalizedPayload = normalizeChangePassportEventPayload(type, payload);
  if (events.length === 0) {
    if (type !== "passport.created") throw new Error("The first event must be passport.created");
    if (normalizedActor.organizationId !== normalizedPayload.organizationId) {
      throw new Error("creator organization does not match the passport organization");
    }
    return { actor: normalizedActor, payload: normalizedPayload };
  }
  if (type === "passport.created") throw new Error("passport.created can occur only once");
  const projection = projectChangePassportEvents(events, {
    valid: true,
    reasons: [],
    eventCount: events.length,
    headHash: events.at(-1)?.eventHash || null,
    validSignatures: events.length
  });
  if (!projection) throw new Error("Passport event history cannot be projected");
  if (projection.supersededBy) throw new Error("A superseded passport is terminal");
  if (normalizedActor.organizationId !== projection.organizationId) {
    throw new Error("actor organization does not match the passport organization");
  }
  if (type === "proposal.recorded") {
    if (projection.decision.state !== "proposed" || projection.evidence.state !== "collecting") {
      throw new Error("proposal can be replaced only before evidence freezes");
    }
    if (normalizedPayload.proposalId !== projection.proposal.proposalId) {
      throw new Error("proposal.recorded cannot replace the frozen proposal identity");
    }
  }
  if (["evidence.admitted", "evidence.excluded"].includes(type) && projection.evidence.state !== "collecting") {
    throw new Error("evidence cannot change after the evidence manifest freezes");
  }
  if (type === "evidence.frozen") {
    if (projection.evidence.state !== "collecting") throw new Error("evidence can freeze only once");
    if (projection.evidence.admitted.length === 0) throw new Error("evidence cannot freeze empty");
    const admittedIds = projection.evidence.admitted.map((item) => item.evidenceId).sort();
    if (canonicalChangePassportJson(admittedIds) !== canonicalChangePassportJson(normalizedPayload.evidenceIds)) {
      throw new Error("evidence freeze IDs do not match admitted evidence");
    }
  }
  if (type === "evaluation.recorded") {
    if (projection.evidence.state !== "frozen") throw new Error("evaluation requires frozen evidence");
    if (normalizedActor.authorityId !== projection.evaluator.authorityId) {
      throw new Error("evaluation actor does not match the frozen evaluator authority");
    }
    for (const [field, expected] of [
      ["evaluatorId", projection.evaluator.evaluatorId],
      ["evaluatorAuthorityId", projection.evaluator.authorityId],
      ["evaluatorHash", projection.evaluator.evaluatorHash],
      ["suiteHash", projection.evaluator.suiteHash],
      ["contractHash", projection.evaluator.contractHash],
      ["baselineHash", projection.proposal.baselineHash],
      ["candidateHash", projection.proposal.candidateHash],
      ["evidenceManifestHash", projection.evidence.manifestHash]
    ]) {
      if (normalizedPayload[field] !== expected) throw new Error(`evaluation ${field} mismatch`);
    }
    if (projection.evaluations.some((entry) => entry.evaluationId === normalizedPayload.evaluationId)) {
      throw new Error("evaluation identity is already recorded");
    }
  }
  if (type === "trigger.declared") {
    const rule = (projection.policy.reopeningRules || []).find((entry) => entry.ruleId === normalizedPayload.ruleId);
    if (!rule) throw new Error("declared trigger is not present in the frozen policy");
    for (const field of [
      "sourceKind",
      "observationKind",
      "targetId",
      "action",
      "sensorAuthorityId",
      "freshnessMilliseconds"
    ]) {
      if (normalizedPayload[field] !== rule[field]) throw new Error(`declared trigger ${field} mismatch`);
    }
    if (canonicalChangePassportJson(normalizedPayload.condition) !== canonicalChangePassportJson(rule.match)) {
      throw new Error("declared trigger condition mismatch");
    }
    if (projection.triggers.declared.some((entry) => entry.ruleId === normalizedPayload.ruleId)) {
      throw new Error("trigger rule is already declared");
    }
  }
  if (type === "decision.recorded") {
    if (projection.evidence.state !== "frozen") throw new Error("decision requires frozen evidence");
    if (normalizedPayload.policyHash !== projection.policy.policyHash) {
      throw new Error("decision policyHash mismatch");
    }
    const evaluationIds = new Set(projection.evaluations.map((entry) => entry.evaluationId));
    if (normalizedPayload.evaluationIds.some((id) => !evaluationIds.has(id))) {
      throw new Error("decision references an unknown evaluation");
    }
    const reviewIds = new Set(projection.reviews.map((entry) => entry.reviewId));
    if (normalizedPayload.reviewIds.some((id) => !reviewIds.has(id))) {
      throw new Error("decision references an unknown review");
    }
  }
  if (type === "effect.requested") {
    if (projection.decision.state !== "approved") throw new Error("effect requires an approved decision");
    if (normalizedPayload.candidateHash !== projection.proposal.candidateHash) {
      throw new Error("effect candidateHash mismatch");
    }
    const decisionEvent = eventByHash(events, normalizedPayload.decisionEventHash);
    if (decisionEvent?.type !== "decision.recorded" || decisionEvent.payload?.state !== "approved") {
      throw new Error("effect must bind the active approved decision event");
    }
    if (projection.effect.requests.some((entry) => entry.effectId === normalizedPayload.effectId)) {
      throw new Error("effect identity is already requested");
    }
  }
  if (type === "effect.recorded") {
    const request = projection.effect.requests.find((entry) => entry.effectId === normalizedPayload.effectId);
    if (!request) throw new Error("effect result requires a matching request");
    if (request.targetId !== normalizedPayload.targetId || request.candidateHash !== normalizedPayload.candidateHash) {
      throw new Error("effect result does not match its request");
    }
  }
  if (type === "trigger.observed") {
    if (!projection.triggers.declared.some((entry) => entry.ruleId === normalizedPayload.ruleId)) {
      throw new Error("observed trigger rule is not declared");
    }
    if (projection.triggers.observed.some((entry) => entry.deduplicationKey === normalizedPayload.deduplicationKey)) {
      throw new Error("trigger observation is a duplicate");
    }
  }
  if (type === "decision.reopened") {
    const trigger = eventByHash(events, normalizedPayload.triggerEventHash);
    if (trigger?.type !== "trigger.observed" || trigger.payload?.ruleId !== normalizedPayload.ruleId) {
      throw new Error("reopening requires the matching observed trigger event");
    }
    if (!["approved", "reopened"].includes(projection.decision.state)) {
      throw new Error("only an approved or reopened decision can reopen");
    }
  }
  if (type === "rollback.requested") {
    if (!["applied", "degraded", "rollback_failed"].includes(projection.effect.state)) {
      throw new Error("rollback requires an applied, degraded, or previously failed rollback effect");
    }
    if (!["reopened", "revoked"].includes(projection.decision.state)) {
      throw new Error("rollback requires a reopened or revoked decision");
    }
    if (normalizedPayload.authorityId !== projection.rollback.authorityId) {
      throw new Error("rollback authority does not match the frozen contract");
    }
    if (normalizedPayload.rollbackArtifactHash !== projection.rollback.artifactHash) {
      throw new Error("rollback artifact does not match the frozen contract");
    }
    if (projection.effect.rollbackRequests.some((entry) => entry.rollbackId === normalizedPayload.rollbackId)) {
      throw new Error("rollback identity is already requested");
    }
  }
  if (type === "rollback.recorded") {
    if (!projection.effect.rollbackRequests.some((entry) => entry.rollbackId === normalizedPayload.rollbackId)) {
      throw new Error("rollback result requires a matching request");
    }
  }
  return { actor: normalizedActor, payload: normalizedPayload };
}
async function verifyChangePassportEvents(events = [], cryptoApi = globalThis.crypto) {
  const reasons = [];
  let previousHash = null;
  let passportId = null;
  let validSignatures = 0;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event?.schema !== CHANGE_PASSPORT_EVENT_SCHEMA) reasons.push(`event ${index} schema mismatch`);
    if (event?.sequence !== index + 1) reasons.push(`event ${index} sequence mismatch`);
    if (event?.previousEventHash !== previousHash) reasons.push(`event ${index} previous hash mismatch`);
    if (index === 0) passportId = event?.passportId || null;
    else if (event?.passportId !== passportId) reasons.push(`event ${index} passportId mismatch`);
    if (!EVENT_TYPE_SET.has(event?.type)) reasons.push(`event ${index} type unsupported`);
    try {
      const expectedHash = await hashChangePassportValue(eventHashInput(event), cryptoApi);
      if (event?.eventHash !== expectedHash) reasons.push(`event ${index} hash mismatch`);
    } catch (error) {
      reasons.push(`event ${index} hash failed: ${error.message}`);
    }
    if (await verifyEventSignature(event, cryptoApi)) validSignatures += 1;
    else reasons.push(`event ${index} signature invalid`);
    try {
      validateChangePassportTransition(events.slice(0, index), event.type, event.payload, event.actor);
    } catch (error) {
      reasons.push(`event ${index} transition invalid: ${error.message}`);
    }
    previousHash = event?.eventHash || null;
  }
  return {
    valid: events.length > 0 && reasons.length === 0,
    eventCount: events.length,
    validSignatures,
    headHash: previousHash,
    passportId,
    reasons
  };
}
function projectChangePassportEvents(events = [], integrity = null) {
  if (events.length === 0 || events[0]?.type !== "passport.created") return null;
  const started = events[0].payload;
  const projection = {
    schema: CHANGE_PASSPORT_SCHEMA,
    passportId: started.passportId,
    organizationId: started.organizationId,
    changeClass: started.changeClass,
    proposal: cloneJson(started.proposal),
    policy: cloneJson(started.policy),
    evaluator: cloneJson(started.evaluator),
    budget: cloneJson(started.budget),
    rollback: cloneJson(started.rollback),
    evidenceCutoff: started.evidenceCutoff,
    createdAt: started.createdAt,
    updatedAt: events[0].timestamp,
    sourceEpisode: cloneJson(started.sourceEpisode),
    evidence: {
      state: "collecting",
      manifestHash: null,
      admitted: [],
      excluded: [],
      invalidations: []
    },
    decision: {
      state: "proposed",
      current: null,
      history: [],
      reopenings: [],
      revocations: []
    },
    effect: {
      state: "not_applied",
      current: null,
      requests: [],
      history: [],
      rollbackRequests: [],
      rollbackHistory: []
    },
    objections: [],
    evaluations: [],
    reviews: [],
    outcomes: [],
    triggers: { declared: [], observed: [] },
    supersededBy: null,
    integrity: integrity || {
      valid: false,
      eventCount: events.length,
      validSignatures: 0,
      headHash: events.at(-1)?.eventHash || null,
      reasons: ["integrity not verified"]
    }
  };
  for (const event of events.slice(1)) {
    const payload = cloneJson(event.payload);
    const withEvent = { ...payload, eventHash: event.eventHash, actor: cloneJson(event.actor) };
    projection.updatedAt = event.timestamp;
    switch (event.type) {
      case "proposal.recorded":
        projection.proposal = payload;
        break;
      case "evidence.admitted":
        projection.evidence.admitted = [
          ...projection.evidence.admitted.filter((entry) => entry.evidenceId !== payload.evidenceId),
          withEvent
        ];
        projection.evidence.state = "collecting";
        projection.evidence.manifestHash = null;
        break;
      case "evidence.excluded":
        projection.evidence.excluded = [
          ...projection.evidence.excluded.filter((entry) => entry.evidenceId !== payload.evidenceId),
          withEvent
        ];
        break;
      case "evidence.frozen":
        projection.evidence.state = "frozen";
        projection.evidence.manifestHash = payload.manifestHash;
        break;
      case "evidence.invalidated":
        projection.evidence.state = "invalidated";
        projection.evidence.invalidations.push(withEvent);
        break;
      case "objection.recorded":
        projection.objections.push(withEvent);
        if (projection.decision.state === "proposed") projection.decision.state = "contested";
        break;
      case "evaluation.recorded":
        projection.evaluations.push(withEvent);
        break;
      case "review.recorded":
        projection.reviews.push(withEvent);
        for (const objectionId of payload.resolvesObjectionIds) {
          const objection = projection.objections.find((entry) => entry.objectionId === objectionId);
          if (objection) objection.resolution = payload.reviewId;
        }
        if (payload.verdict === "contest") projection.decision.state = "contested";
        break;
      case "decision.recorded":
        projection.decision.state = payload.state;
        projection.decision.current = withEvent;
        projection.decision.history.push(withEvent);
        break;
      case "effect.requested":
        projection.effect.requests.push(withEvent);
        break;
      case "effect.recorded":
        projection.effect.history.push(withEvent);
        projection.effect.current = withEvent;
        projection.effect.state = payload.status === "applied" ? "applied" : "not_applied";
        break;
      case "outcome.recorded":
        projection.outcomes.push(withEvent);
        if (payload.status === "degraded" && projection.effect.state === "applied") {
          projection.effect.state = "degraded";
        }
        break;
      case "trigger.declared":
        projection.triggers.declared.push(withEvent);
        break;
      case "trigger.observed":
        projection.triggers.observed.push(withEvent);
        break;
      case "decision.reopened":
        projection.decision.state = "reopened";
        projection.decision.reopenings.push(withEvent);
        break;
      case "decision.revoked":
        projection.decision.state = "revoked";
        projection.decision.revocations.push(withEvent);
        break;
      case "rollback.requested":
        projection.effect.state = "rollback_requested";
        projection.effect.rollbackRequests.push(withEvent);
        break;
      case "rollback.recorded":
        projection.effect.rollbackHistory.push(withEvent);
        if (payload.status === "succeeded") projection.effect.state = "rolled_back";
        if (payload.status === "failed") projection.effect.state = "rollback_failed";
        break;
      case "passport.superseded":
        projection.evidence.state = "superseded";
        projection.supersededBy = payload.successorPassportId;
        break;
      default:
        break;
    }
  }
  projection.evidence.admitted.sort((left, right) => left.evidenceId.localeCompare(right.evidenceId));
  projection.evidence.excluded.sort((left, right) => left.evidenceId.localeCompare(right.evidenceId));
  return projection;
}
async function verifyChangePassportExport(exported = {}, options = {}) {
  const reasons = [];
  if (exported.schema !== CHANGE_PASSPORT_EXPORT_SCHEMA) reasons.push("export schema mismatch");
  const unsigned = cloneJson(exported);
  delete unsigned.exportHash;
  try {
    const expectedHash = await hashChangePassportValue(unsigned, options.cryptoApi || globalThis.crypto);
    if (exported.exportHash !== expectedHash) reasons.push("export hash mismatch");
  } catch (error) {
    reasons.push(`export hash failed: ${error.message}`);
  }
  const integrity = await verifyChangePassportEvents(
    Array.isArray(exported.events) ? exported.events : [],
    options.cryptoApi || globalThis.crypto
  );
  reasons.push(...integrity.reasons.map((reason) => `events: ${reason}`));
  const projection = projectChangePassportEvents(exported.events || [], integrity);
  if (!projection) reasons.push("projection cannot be reconstructed");
  else if (canonicalChangePassportJson(projection) !== canonicalChangePassportJson(exported.projection)) {
    reasons.push("exported projection does not match event replay");
  }
  if (projection && canonicalChangePassportJson(projection.policy) !== canonicalChangePassportJson(exported.policy)) {
    reasons.push("exported policy does not match event replay");
  }
  const expectedEvidence = projection?.evidence?.admitted?.map((entry) => ({
    evidenceId: entry.evidenceId,
    kind: entry.kind,
    digest: entry.digest,
    source: entry.source,
    uri: entry.uri,
    custody: cloneJson(entry.custody)
  })) || [];
  if (canonicalChangePassportJson(expectedEvidence) !== canonicalChangePassportJson(exported.evidenceManifest || [])) {
    reasons.push("evidence manifest does not match event replay");
  }
  return {
    valid: reasons.length === 0,
    reasons,
    integrity,
    projection,
    exportHash: exported.exportHash || null
  };
}

// packages/change-passport/src/index.ts
var ChangePassportHttpError = class extends Error {
  status;
  code;
  body;
  constructor(message, status, body) {
    super(message);
    this.name = "ChangePassportHttpError";
    this.status = status;
    this.code = typeof body === "object" && body && "code" in body ? String(body.code || "") : null;
    this.body = body;
  }
};
var ChangePassportClient = class {
  baseUrl;
  accessToken;
  clientId;
  fetchImpl;
  constructor(options) {
    this.baseUrl = String(options.baseUrl || "").replace(/\/+$/, "");
    if (!this.baseUrl) throw new Error("Change Passport baseUrl is required");
    this.accessToken = options.accessToken ? String(options.accessToken) : null;
    this.clientId = String(options.clientId || "reploid-change-passport-sdk");
    const selectedFetch = options.fetchImpl || globalThis.fetch;
    if (typeof selectedFetch !== "function") throw new Error("fetch is unavailable");
    this.fetchImpl = selectedFetch.bind(globalThis);
  }
  async request(path, init = {}) {
    const headers = new Headers(init.headers || {});
    headers.set("Accept", "application/json");
    headers.set("X-Reploid-Client-Id", this.clientId);
    if (this.accessToken) headers.set("Authorization", `Bearer ${this.accessToken}`);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
    const raw = await response.text();
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = { raw };
    }
    if (!response.ok) {
      const message = typeof body === "object" && body && "error" in body ? String(body.error) : `Change Passport request failed with ${response.status}`;
      throw new ChangePassportHttpError(message, response.status, body);
    }
    return body;
  }
  writeHeaders(idempotencyKey) {
    if (!idempotencyKey) throw new Error("idempotencyKey is required");
    return { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey };
  }
  async createPassport(payload, options) {
    return this.request("/passports", {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ payload, role: options.role })
    });
  }
  async listPassports() {
    const result = await this.request("/passports");
    return result.passports;
  }
  async getPrincipal() {
    return this.request("/principal");
  }
  async getPassport(passportId) {
    return this.request(`/passports/${encodeURIComponent(passportId)}`);
  }
  async getEvents(passportId) {
    const result = await this.request(
      `/passports/${encodeURIComponent(passportId)}/events`
    );
    return result.events;
  }
  async appendEvent(passportId, type, payload, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/events`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ type, payload, role: options.role })
    });
  }
  async submitEvidence(passportId, payload, options) {
    return this.appendEvent(passportId, "evidence.admitted", payload, options);
  }
  async excludeEvidence(passportId, payload, options) {
    return this.appendEvent(passportId, "evidence.excluded", payload, options);
  }
  async recordObjection(passportId, payload, options) {
    return this.appendEvent(passportId, "objection.recorded", payload, options);
  }
  async submitEvaluation(passportId, payload, options) {
    return this.appendEvent(passportId, "evaluation.recorded", payload, options);
  }
  async recordReview(passportId, payload, options) {
    return this.appendEvent(passportId, "review.recorded", payload, options);
  }
  async requestDecision(passportId, payload, options) {
    return this.appendEvent(passportId, "decision.recorded", payload, options);
  }
  async recordEffect(passportId, payload, options) {
    return this.appendEvent(passportId, "effect.recorded", payload, options);
  }
  async recordOutcome(passportId, payload, options) {
    return this.appendEvent(passportId, "outcome.recorded", payload, options);
  }
  async observeTrigger(passportId, payload, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/triggers`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ payload, role: options.role })
    });
  }
  async observeStandardTrigger(passportId, input, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/triggers/standard`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ ...input, role: options.role })
    });
  }
  async requestRollback(passportId, payload, options) {
    return this.appendEvent(passportId, "rollback.requested", payload, options);
  }
  async executeEffect(passportId, payload, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/effects/execute`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ payload, role: options.role })
    });
  }
  async executeRollback(passportId, payload, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/rollbacks/execute`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ payload, role: options.role })
    });
  }
  async exportPassport(passportId) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/export`);
  }
  async verifyPassport(exported) {
    return verifyChangePassportExport(exported);
  }
};
var index_default = ChangePassportClient;
export {
  ChangePassportClient,
  ChangePassportHttpError,
  index_default as default
};
