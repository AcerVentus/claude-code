// The data and formulas that the engine is checked with. The same formulas are given to LibreOffice
// (tests/core-oracle.test.mjs) and the two sets of results are compared.

/** What sheet "D" holds: [cell, what is typed]. */
export const DATA = [];
const col = (letter, list) => list.forEach((t, i) => { if (t !== null) DATA.push([`${letter}${i + 1}`, t]); });
col('A', ['3', '8', '-2', '15', '4.5', '8', '0', '21', '7', '12']);
col('B', ['2.5', '1', '9', '4', '6', '3', '7.25', '5', '10', '8']);
col('C', ['apple', 'Banana', 'cherry', 'apple', 'date', 'Elder', 'fig', 'apple', 'grape', 'banana']);
col('D', ['2024-01-15', '2024-02-29', '2023-12-31', '2024-03-10', '2022-07-04', '2024-11-28', '2025-01-01', '2024-06-15', '2024-08-20', '2023-05-05']);
col('E', ['1', 'x', 'TRUE', null, '5', "'7", '0', 'FALSE', '2.5', null]);
// a small database
col('F', ['Name', 'Ann', 'Bob', 'Cy', 'Dee', 'Eve', 'Ann']);
col('G', ['Team', 'red', 'blue', 'red', 'green', 'blue', 'green']);
col('H', ['Score', '71', '85', '90', '64', '85', '58']);
col('I', ['Age', '31', '45', '28', '39', '52', '31']);
// a sorted lookup table
col('J', ['10', '20', '30', '40', '50']);
col('K', ['ten', 'twenty', 'thirty', 'forty', 'fifty']);
col('L', ['1.1', '2.2', '3.3', '4.4', '5.5']);
// criteria for the database functions
col('M', ['Team', 'red']);
col('N', ['Score', '>70']);
// a matrix, cash flows and dates for them
col('O', ['2', '1', '0']);
col('P', ['1', '3', '1']);
col('Q', ['0', '1', '4']);
col('R', ['-1000', '300', '420', '680', '150']);
col('S', ['2024-01-01', '2024-04-01', '2024-09-15', '2025-02-01', '2025-06-30']);
// texts
col('T', ['  Hello   World  ', 'The quick brown fox', 'a,b;c,d', 'İstanbul 2024', '12.5', 'x-y-z', 'MiXed Case text']);
// holidays
col('U', ['2024-01-01', '2024-12-25', '2024-07-04']);

/**
 * Formulas with a single result each. They are written for a sheet other than "D", so every reference names D.
 * An entry is a formula, or [formula, note] where the note says why LibreOffice is not asked.
 */
export const CASES = [
  // arithmetic and operators
  '1+2*3', '(1+2)*3', '2^3^2', '-2^2', '10/4', '7-10', '50%', '2*-3', '"a"&"b"&1', '1=1', '1<>1', '"a"<"B"', '"abc"="ABC"', '2>=2', '1<"a"', 'TRUE>5', '"10"+5', '-"3"', '3&4', '1/3*3=1', '0.1+0.2=0.3', '1E3+1', '5-5.0000000000001',
  'D!A1+D!B1', 'SUM(D!A1:A10)', 'SUM(D!A1:A10,D!B1:B10,5)', 'SUM(D!A:A)', 'SUM(D!1:1)', 'SUM(D!E1:E10)', 'D!A4%',
  // maths
  'ABS(-3.5)', 'SIGN(-2)', 'SIGN(0)', 'SQRT(16)', 'SQRT(-1)', 'POWER(2,10)', 'POWER(-8,1/3)', 'EXP(1)', 'LN(10)', 'LOG(100)', 'LOG(8,2)', 'LOG10(1000)', 'PI()', 'SQRTPI(2)',
  'INT(-3.5)', 'INT(3.9)', 'TRUNC(-3.57,1)', 'TRUNC(3.99)', 'ROUND(2.5,0)', 'ROUND(-2.5,0)', 'ROUND(1.005,2)', 'ROUND(1234.567,-2)', 'ROUNDUP(3.14159,2)', 'ROUNDUP(-3.1,0)', 'ROUNDDOWN(3.999,1)', 'ROUNDDOWN(-3.9,0)',
  'MROUND(10,3)', 'MROUND(-10,-3)', 'MROUND(7.5,5)', 'CEILING(2.5,1)', 'CEILING(-2.5,-2)', 'CEILING(-2.5,2)', 'CEILING(7,5)', 'FLOOR(2.5,1)', 'FLOOR(-2.5,-2)', 'FLOOR(-2.5,2)', 'FLOOR(7,5)',
  'CEILING.MATH(24.3,5)', 'CEILING.MATH(-8.1,2)', 'CEILING.MATH(-5.5,2,-1)', 'FLOOR.MATH(24.3,5)', 'FLOOR.MATH(-8.1,2)', 'FLOOR.MATH(-5.5,2,-1)', 'CEILING.PRECISE(-4.3,2)', 'FLOOR.PRECISE(-4.3,2)', 'ISO.CEILING(4.3,2)',
  'EVEN(3)', 'EVEN(-1)', 'ODD(2)', 'ODD(-2)', 'MOD(10,3)', 'MOD(-10,3)', 'MOD(10,-3)', 'MOD(5.5,2)', 'MOD(1,0)', 'QUOTIENT(17,5)', 'QUOTIENT(-17,5)',
  'GCD(24,36)', 'GCD(7,0)', 'LCM(4,6)', 'LCM(3,5,7)', 'FACT(5)', 'FACT(0)', 'FACT(170)', 'FACTDOUBLE(7)', 'FACTDOUBLE(8)', 'COMBIN(10,3)', 'COMBINA(4,3)', 'PERMUT(10,3)', 'PERMUTATIONA(3,2)', 'MULTINOMIAL(2,3,4)',
  'SIN(1)', 'COS(1)', 'TAN(1)', 'ASIN(0.5)', 'ACOS(0.5)', 'ATAN(1)', 'ATAN2(1,1)', 'ATAN2(-1,-1)', 'SINH(1)', 'COSH(1)', 'TANH(1)', 'ASINH(1)', 'ACOSH(2)', 'ATANH(0.5)', 'COT(1)', 'COTH(1)', 'ACOT(2)', 'ACOTH(2)', 'SEC(1)', 'CSC(1)', 'SECH(1)', 'CSCH(1)',
  'DEGREES(PI())', 'RADIANS(180)', 'PRODUCT(D!A1:A3)', 'PRODUCT(2,3,4)', 'SUMSQ(3,4)', 'SUMSQ(D!A1:A10)', 'SUMPRODUCT(D!A1:A10,D!B1:B10)', 'SUMPRODUCT((D!A1:A10>5)*D!B1:B10)', 'SUMPRODUCT(--(D!C1:C10="apple"),D!A1:A10)',
  'SUMX2MY2(D!A1:A5,D!B1:B5)', 'SUMX2PY2(D!A1:A5,D!B1:B5)', 'SUMXMY2(D!A1:A5,D!B1:B5)', 'ROMAN(1994)', 'ROMAN(499)', 'ARABIC("MCMXCIV")', 'BASE(255,16)', 'BASE(5,2,8)', 'DECIMAL("FF",16)', 'DECIMAL("zz",36)',
  'DELTA(5,5)', 'DELTA(5,4)', 'GESTEP(5,4)', 'GESTEP(3,4)', 'ERF(0.5)', 'ERF(0.2,0.8)', 'ERFC(0.5)', 'ERF.PRECISE(1)', 'ERFC.PRECISE(1)', 'GAMMA(5)', 'GAMMA(0.5)', 'GAMMALN(10)', 'GAMMALN.PRECISE(4.5)',
  'BITAND(12,10)', 'BITOR(12,10)', 'BITXOR(12,10)', 'BITLSHIFT(3,4)', 'BITRSHIFT(48,4)',
  'BIN2DEC("1010")', 'BIN2DEC("1111111111")', 'BIN2HEX("11111011")', 'BIN2OCT("1001")', 'DEC2BIN(9)', 'DEC2BIN(-3)', 'DEC2BIN(5,8)', 'DEC2HEX(255)', 'DEC2HEX(-1)', 'DEC2OCT(64)', 'HEX2DEC("FF")', 'HEX2DEC("FFFFFFFFFF")', 'HEX2BIN("F")', 'HEX2OCT("1F")', 'OCT2DEC("17")', 'OCT2BIN("7")', 'OCT2HEX("17")',
  'CONVERT(1,"mi","km")', 'CONVERT(100,"C","F")', 'CONVERT(1,"kg","lbm")', 'CONVERT(1,"hr","sec")', 'CONVERT(1,"gal","l")', 'CONVERT(2,"m","ft")', 'CONVERT(1,"m","kg")',
  // conditional sums and counts
  'SUMIF(D!A1:A10,">5")', 'SUMIF(D!C1:C10,"apple",D!A1:A10)', 'SUMIF(D!C1:C10,"b*",D!A1:A10)', 'SUMIF(D!C1:C10,"?????",D!B1:B10)', 'SUMIF(D!A1:A10,8)', 'SUMIF(D!A1:A10,"<>8")', 'SUMIF(D!C1:C10,"<>apple",D!A1:A10)', 'SUMIF(D!A1:A10,"<="&D!A5)',
  'SUMIFS(D!A1:A10,D!C1:C10,"apple",D!B1:B10,">3")', 'SUMIFS(D!B1:B10,D!A1:A10,">=7",D!A1:A10,"<=12")', 'COUNTIF(D!A1:A10,">5")', 'COUNTIF(D!C1:C10,"apple")', 'COUNTIF(D!C1:C10,"*an*")', 'COUNTIF(D!E1:E10,"")', 'COUNTIF(D!E1:E10,"<>")', 'COUNTIF(D!E1:E10,TRUE)', 'COUNTIF(D!E1:E10,7)', 'COUNTIF(D!A1:A10,D!A2)',
  'COUNTIFS(D!C1:C10,"apple",D!A1:A10,">3")', 'COUNTIFS(D!A1:A10,">0",D!B1:B10,"<5")', 'AVERAGEIF(D!A1:A10,">5")', 'AVERAGEIF(D!C1:C10,"apple",D!B1:B10)', 'AVERAGEIF(D!A1:A10,">100")', 'AVERAGEIFS(D!A1:A10,D!C1:C10,"apple",D!B1:B10,">3")',
  'MAXIFS(D!A1:A10,D!C1:C10,"apple")', 'MINIFS(D!A1:A10,D!C1:C10,"apple")', 'MAXIFS(D!A1:A10,D!B1:B10,"<5",D!A1:A10,"<10")', 'MINIFS(D!B1:B10,D!A1:A10,">100")',
  // statistics
  'AVERAGE(D!A1:A10)', 'AVERAGE(D!E1:E10)', 'AVERAGEA(D!E1:E10)', 'COUNT(D!E1:E10)', 'COUNTA(D!E1:E10)', 'COUNTBLANK(D!E1:E10)', 'COUNT(1,"2",TRUE,"x")', 'MAX(D!A1:A10)', 'MIN(D!A1:A10)', 'MAXA(D!E1:E10)', 'MINA(D!E1:E10)', 'MAX("5",3)', 'MIN(D!E2:E4)',
  'MEDIAN(D!A1:A10)', 'MEDIAN(1,2,3,4)', 'MODE(D!A1:A10)', 'MODE.SNGL(D!A1:A10)', 'MODE(1,2,3)', 'SUM(MODE.MULT(1,2,2,3,3))', 'LARGE(D!A1:A10,2)', 'SMALL(D!A1:A10,2)', 'LARGE(D!A1:A10,11)', 'RANK(8,D!A1:A10)', 'RANK(8,D!A1:A10,1)', 'RANK.EQ(21,D!A1:A10)', 'RANK.AVG(8,D!A1:A10)',
  'STDEV(D!A1:A10)', 'STDEV.S(D!A1:A10)', 'STDEV.P(D!A1:A10)', 'STDEVP(D!A1:A10)', 'STDEVA(D!E1:E10)', 'STDEVPA(D!E1:E10)', 'VAR(D!A1:A10)', 'VAR.S(D!A1:A10)', 'VAR.P(D!A1:A10)', 'VARP(D!A1:A10)', 'VARA(D!E1:E10)', 'VARPA(D!E1:E10)',
  'AVEDEV(D!A1:A10)', 'DEVSQ(D!A1:A10)', 'GEOMEAN(D!B1:B10)', 'HARMEAN(D!B1:B10)', 'KURT(D!A1:A10)', 'SKEW(D!A1:A10)', 'SKEW.P(D!A1:A10)', 'TRIMMEAN(D!A1:A10,0.2)',
  'PERCENTILE(D!A1:A10,0.3)', 'PERCENTILE.INC(D!A1:A10,0.9)', 'PERCENTILE.EXC(D!A1:A10,0.3)', 'QUARTILE(D!A1:A10,1)', 'QUARTILE.INC(D!A1:A10,3)', 'QUARTILE.EXC(D!A1:A10,1)', 'PERCENTRANK(D!A1:A10,8)', 'PERCENTRANK.INC(D!A1:A10,10)', 'PERCENTRANK.EXC(D!A1:A10,8)',
  'CORREL(D!A1:A10,D!B1:B10)', 'PEARSON(D!A1:A10,D!B1:B10)', 'RSQ(D!A1:A10,D!B1:B10)', 'COVAR(D!A1:A10,D!B1:B10)', 'COVARIANCE.P(D!A1:A10,D!B1:B10)', 'COVARIANCE.S(D!A1:A10,D!B1:B10)', 'SLOPE(D!B1:B10,D!A1:A10)', 'INTERCEPT(D!B1:B10,D!A1:A10)', 'STEYX(D!B1:B10,D!A1:A10)',
  'FORECAST(10,D!B1:B10,D!A1:A10)', 'FORECAST.LINEAR(10,D!B1:B10,D!A1:A10)', 'SUM(TREND(D!B1:B10,D!A1:A10))', 'INDEX(LINEST(D!B1:B10,D!A1:A10),1,1)', 'INDEX(LINEST(D!B1:B10,D!A1:A10),1,2)', 'SUM(FREQUENCY(D!A1:A10,D!J1:J2))', 'INDEX(FREQUENCY(D!A1:A10,D!J1:J2),1)',
  'STANDARDIZE(42,40,1.5)', 'FISHER(0.75)', 'FISHERINV(0.9729551)', 'PHI(0.75)', 'GAUSS(2)',
  'NORM.DIST(42,40,1.5,TRUE)', 'NORM.DIST(42,40,1.5,FALSE)', 'NORMDIST(42,40,1.5,TRUE)', 'NORM.INV(0.9,40,1.5)', 'NORMINV(0.9,40,1.5)', 'NORM.S.DIST(1.33,TRUE)', 'NORM.S.DIST(1.33,FALSE)', 'NORMSDIST(1.33)', 'NORM.S.INV(0.9)', 'NORMSINV(0.05)',
  'LOGNORM.DIST(4,3.5,1.2,TRUE)', 'LOGNORM.DIST(4,3.5,1.2,FALSE)', 'LOGNORMDIST(4,3.5,1.2)', 'LOGNORM.INV(0.04,3.5,1.2)', 'LOGINV(0.04,3.5,1.2)',
  'T.DIST(1.5,10,TRUE)', 'T.DIST(1.5,10,FALSE)', 'T.DIST.2T(1.5,10)', 'T.DIST.RT(1.5,10)', 'TDIST(1.5,10,2)', 'TDIST(1.5,10,1)', 'T.INV(0.75,10)', 'T.INV.2T(0.05,10)', 'TINV(0.05,10)',
  'CHISQ.DIST(3,4,TRUE)', 'CHISQ.DIST(3,4,FALSE)', 'CHISQ.DIST.RT(3,4)', 'CHIDIST(3,4)', 'CHISQ.INV(0.5,4)', 'CHISQ.INV.RT(0.05,4)', 'CHIINV(0.05,4)',
  'F.DIST(2,5,10,TRUE)', 'F.DIST(2,5,10,FALSE)', 'F.DIST.RT(2,5,10)', 'FDIST(2,5,10)', 'F.INV(0.9,5,10)', 'F.INV.RT(0.1,5,10)', 'FINV(0.1,5,10)',
  'BINOM.DIST(3,10,0.5,FALSE)', 'BINOM.DIST(3,10,0.5,TRUE)', 'BINOMDIST(3,10,0.5,TRUE)', 'BINOM.DIST.RANGE(10,0.5,3,5)', 'BINOM.INV(10,0.5,0.6)', 'CRITBINOM(10,0.5,0.6)', 'NEGBINOM.DIST(3,5,0.5,FALSE)', 'NEGBINOM.DIST(3,5,0.5,TRUE)', 'NEGBINOMDIST(3,5,0.5)',
  'POISSON.DIST(3,2.5,FALSE)', 'POISSON.DIST(3,2.5,TRUE)', 'POISSON(3,2.5,TRUE)', 'EXPON.DIST(0.5,2,TRUE)', 'EXPON.DIST(0.5,2,FALSE)', 'EXPONDIST(0.5,2,TRUE)', 'WEIBULL.DIST(1.5,2,3,TRUE)', 'WEIBULL.DIST(1.5,2,3,FALSE)', 'WEIBULL(1.5,2,3,TRUE)',
  'GAMMA.DIST(2,3,1.5,TRUE)', 'GAMMA.DIST(2,3,1.5,FALSE)', 'GAMMADIST(2,3,1.5,TRUE)', 'GAMMA.INV(0.5,3,1.5)', 'GAMMAINV(0.5,3,1.5)', 'BETA.DIST(0.4,2,3,TRUE)', 'BETA.DIST(0.4,2,3,FALSE)', 'BETADIST(0.4,2,3)', 'BETA.DIST(3,2,3,TRUE,1,5)', 'BETA.INV(0.5,2,3)', 'BETAINV(0.5,2,3)',
  'HYPGEOM.DIST(2,5,8,20,FALSE)', 'HYPGEOM.DIST(2,5,8,20,TRUE)', 'HYPGEOMDIST(2,5,8,20)', 'CONFIDENCE(0.05,2.5,50)', 'CONFIDENCE.NORM(0.05,2.5,50)', 'CONFIDENCE.T(0.05,2.5,50)',
  'T.TEST(D!A1:A10,D!B1:B10,2,1)', 'T.TEST(D!A1:A10,D!B1:B10,2,2)', 'T.TEST(D!A1:A10,D!B1:B10,1,3)', 'TTEST(D!A1:A10,D!B1:B10,2,3)', 'F.TEST(D!A1:A10,D!B1:B10)', 'FTEST(D!A1:A10,D!B1:B10)', 'Z.TEST(D!A1:A10,5)', 'Z.TEST(D!A1:A10,5,3)', 'ZTEST(D!A1:A10,5)', 'CHISQ.TEST(D!O1:P3,D!P1:Q3)', 'CHITEST(D!O1:P3,D!P1:Q3)',
  'SUBTOTAL(9,D!A1:A10)', 'SUBTOTAL(1,D!A1:A10)', 'SUBTOTAL(2,D!E1:E10)', 'SUBTOTAL(3,D!E1:E10)', 'SUBTOTAL(4,D!A1:A10)', 'SUBTOTAL(5,D!A1:A10)', 'SUBTOTAL(6,D!A1:A3)', 'SUBTOTAL(7,D!A1:A10)', 'SUBTOTAL(8,D!A1:A10)', 'SUBTOTAL(10,D!A1:A10)', 'SUBTOTAL(11,D!A1:A10)', 'SUBTOTAL(109,D!A1:A10)',
  'AGGREGATE(9,6,D!A1:A10)', 'AGGREGATE(1,6,D!A1:A10)', 'AGGREGATE(14,6,D!A1:A10,2)', 'AGGREGATE(15,6,D!A1:A10,2)', 'AGGREGATE(4,6,D!A1:A10)', 'AGGREGATE(12,6,D!A1:A10)',
  // logic and information
  'IF(D!A1>2,"yes","no")', 'IF(D!A7,"t","f")', 'IF(FALSE,1)', 'IF(TRUE,,2)', 'IF("true",1,2)', 'IFS(D!A1>5,"big",D!A1>2,"mid",TRUE,"small")', 'IFS(FALSE,1)', 'IFERROR(1/0,"err")', 'IFERROR(5,"err")', 'IFNA(NA(),"none")', 'IFNA(1/0,"none")',
  'AND(TRUE,1,"true")', 'AND(D!A1:A10)', 'OR(FALSE,0)', 'OR(D!A1:A10)', 'XOR(TRUE,TRUE,TRUE)', 'XOR(TRUE,TRUE)', 'NOT(0)', 'NOT("x")', 'TRUE()', 'FALSE()', 'SWITCH(2,1,"one",2,"two","other")', 'SWITCH(9,1,"one",2,"two","other")', 'SWITCH(9,1,"one")', 'CHOOSE(2,"a","b","c")', 'CHOOSE(4,"a","b","c")', 'SUM(CHOOSE(2,D!A1:A3,D!B1:B3))',
  'ISBLANK(D!E4)', 'ISBLANK(D!E1)', 'ISNUMBER(D!E6)', 'ISNUMBER(D!E1)', 'ISTEXT(D!E6)', 'ISNONTEXT(D!E4)', 'ISLOGICAL(D!E3)', 'ISERROR(1/0)', 'ISERR(NA())', 'ISNA(NA())', 'ISEVEN(4)', 'ISEVEN(-3.5)', 'ISODD(7)', 'ISREF(D!A1)', 'ISREF(5)', 'ISFORMULA(D!A1)',
  'N(TRUE)', 'N("x")', 'N(7)', 'T("x")', 'T(5)', 'TYPE(1)', 'TYPE("a")', 'TYPE(TRUE)', 'TYPE(1/0)', 'TYPE({1,2})', 'ERROR.TYPE(1/0)', 'ERROR.TYPE(NA())', 'ERROR.TYPE(#REF!)', 'ERROR.TYPE(5)', 'NA()', '#N/A', '1+#VALUE!', 'SQRT(-4)+1',
  // text
  'LEN(D!T1)', 'TRIM(D!T1)', 'UPPER(D!T2)', 'LOWER(D!T7)', 'PROPER(D!T7)', 'PROPER("o\'neil mc-donald 2nd")', 'LEFT(D!T2,3)', 'LEFT(D!T2)', 'RIGHT(D!T2,3)', 'RIGHT(D!T2,100)', 'MID(D!T2,5,5)', 'MID(D!T2,100,5)', 'LEFT("abc",-1)',
  'FIND("quick",D!T2)', 'FIND("q",D!T2,6)', 'FIND("Q",D!T2)', 'SEARCH("Q",D!T2)', 'SEARCH("b*n",D!T2)', 'SEARCH("?o",D!T2,1)', 'SUBSTITUTE(D!T6,"-","+")', 'SUBSTITUTE(D!T6,"-","+",2)', 'REPLACE(D!T2,1,3,"A")', 'REPLACE("abc",5,1,"x")', 'REPT("ab",3)', 'REPT("x",0)',
  'CONCATENATE("a",1,TRUE)', 'CONCAT(D!C1:C3)', 'CONCAT("x",D!A1:A2)', 'TEXTJOIN(", ",TRUE,D!C1:C4)', 'TEXTJOIN("-",FALSE,D!E1:E5)', 'TEXTJOIN("-",TRUE,D!E1:E5)', 'EXACT("a","A")', 'EXACT("a","a")', 'CHAR(65)', 'CODE("A")', 'UNICHAR(8364)', 'UNICODE("€")', 'CLEAN("a"&CHAR(7)&"b")',
  'VALUE("12.5")', 'VALUE("1,234.5")', 'VALUE("50%")', 'VALUE("2024-03-01")', 'VALUE("x")', 'VALUE("1e3")', 'VALUE(" 42 ")', 'NUMBERVALUE("1.234,5",",",".")', 'NUMBERVALUE("12%")', 'FIXED(1234.567,1)', 'FIXED(1234.567,-1,TRUE)', 'FIXED(0.5,0)', 'DOLLAR(1234.567)', 'DOLLAR(-1234.567,1)',
  'TEXT(1234.567,"#,##0.00")', 'TEXT(0.256,"0.0%")', 'TEXT(D!D1,"yyyy-mm-dd")', 'TEXT(D!D1,"dddd, mmmm d, yyyy")', 'TEXT(D!D1,"mmm-yy")', 'TEXT(D!D2,"d/m/yy")', 'TEXT(0.75,"h:mm AM/PM")', 'TEXT(0.5,"hh:mm:ss")', 'TEXT(1.5,"[h]:mm")', 'TEXT(-5,"0;(0)")', 'TEXT(0,"0;-0;\\z")', 'TEXT(5,"000")', 'TEXT(1234567,"0.00E+00")', 'TEXT(0.5,"# ?/?")', 'TEXT(2.25,"# ?/?")', 'TEXT("abc","@@")', 'TEXT(12.3,"0")', 'TEXT(1234,"#,")', 'TEXT(5,"General")',
  'TEXTBEFORE(D!T6,"-")', 'TEXTBEFORE(D!T6,"-",2)', 'TEXTBEFORE(D!T6,"-",-1)', 'TEXTAFTER(D!T6,"-")', 'TEXTAFTER(D!T6,"-",-1)', 'TEXTAFTER(D!T6,"q")', 'TEXTJOIN("|",TRUE,TEXTSPLIT(D!T3,","))', 'TEXTJOIN("|",TRUE,TEXTSPLIT(D!T3,",",";"))', 'ARRAYTOTEXT(D!A1:A3)', 'ARRAYTOTEXT(D!F2:G3,1)', 'VALUETOTEXT("a",1)',
  'T(D!C1)&" pie"', 'LEN(D!A4)', 'LEFT(D!A8,1)+1', 'UPPER(TRUE)', 'LEN(TRUE)', '"x"&D!E4&"y"', 'DOLLARDE(1.02,16)', 'DOLLARFR(1.125,16)',
  // dates and times
  'DATE(2024,2,29)', 'DATE(2024,14,1)', 'DATE(2024,1,0)', 'DATE(1900,3,1)', 'DATE(99,1,1)', 'YEAR(D!D1)', 'MONTH(D!D1)', 'DAY(D!D2)', 'YEAR(60)', 'DAY(60)', 'MONTH(61)', 'WEEKDAY(D!D1)', 'WEEKDAY(D!D1,2)', 'WEEKDAY(D!D1,3)', 'WEEKDAY(D!D1,11)', 'WEEKDAY(D!D1,16)',
  'WEEKNUM(D!D1)', 'WEEKNUM(D!D3,2)', 'WEEKNUM(D!D3,21)', 'ISOWEEKNUM(D!D3)', 'ISOWEEKNUM(D!D7)', 'EDATE(D!D2,12)', 'EDATE(D!D1,-2)', 'EDATE(DATE(2024,1,31),1)', 'EOMONTH(D!D1,0)', 'EOMONTH(D!D1,1)', 'EOMONTH(D!D1,-12)',
  'DAYS(D!D2,D!D1)', 'DAYS360(D!D1,D!D2)', 'DAYS360(DATE(2024,1,31),DATE(2024,3,31))', 'DAYS360(DATE(2024,1,31),DATE(2024,3,31),TRUE)', 'DAYS360(DATE(2024,2,29),DATE(2024,3,31))', 'DATEDIF(D!D5,D!D1,"y")', 'DATEDIF(D!D5,D!D1,"m")', 'DATEDIF(D!D5,D!D1,"d")', 'DATEDIF(D!D5,D!D1,"ym")', 'DATEDIF(D!D5,D!D1,"md")', 'DATEDIF(D!D5,D!D1,"yd")',
  'YEARFRAC(D!D5,D!D1)', 'YEARFRAC(D!D5,D!D1,1)', 'YEARFRAC(D!D5,D!D1,2)', 'YEARFRAC(D!D5,D!D1,3)', 'YEARFRAC(D!D5,D!D1,4)', 'NETWORKDAYS(D!D1,D!D6)', 'NETWORKDAYS(D!D1,D!D6,D!U1:U3)', 'NETWORKDAYS(D!D6,D!D1)', 'NETWORKDAYS.INTL(D!D1,D!D6,11)', 'NETWORKDAYS.INTL(D!D1,D!D6,"0000011",D!U1:U3)', 'NETWORKDAYS.INTL(D!D1,D!D6,7)',
  'WORKDAY(D!D1,10)', 'WORKDAY(D!D1,-10)', 'WORKDAY(D!D1,200,D!U1:U3)', 'WORKDAY.INTL(D!D1,10,11)', 'WORKDAY.INTL(D!D1,10,"1000001")', 'WORKDAY.INTL(D!D1,-5,7,D!U1:U3)',
  'TIME(13,30,15)', 'TIME(25,0,0)', 'TIME(0,90,0)', 'HOUR(0.75)', 'MINUTE(0.76)', 'SECOND(0.7601)', 'HOUR(D!D1+0.999)', 'TIMEVALUE("6:35 PM")', 'TIMEVALUE("18:35:10")', 'DATEVALUE("2024-03-15")', 'DATEVALUE("15 March 2024")', 'DATEVALUE("3/15/2024")', 'D!D2-D!D1', 'D!D1+30', 'TEXT(D!D1+0.5,"yyyy-mm-dd hh:mm")',
  // lookup and reference
  'VLOOKUP(30,D!J1:L5,2,FALSE)', 'VLOOKUP(35,D!J1:L5,2)', 'VLOOKUP(35,D!J1:L5,2,FALSE)', 'VLOOKUP(5,D!J1:L5,2)', 'VLOOKUP(100,D!J1:L5,3,TRUE)', 'VLOOKUP("bob",D!F1:I7,3,FALSE)', 'VLOOKUP("e*",D!F1:I7,4,FALSE)', 'VLOOKUP(30,D!J1:L5,4,FALSE)', 'HLOOKUP("Score",D!F1:I7,3,FALSE)', 'HLOOKUP("Age",D!F1:I7,2,FALSE)',
  'LOOKUP(35,D!J1:J5,D!K1:K5)', 'LOOKUP(35,D!J1:L5)', 'LOOKUP(5,D!J1:J5,D!K1:K5)', 'LOOKUP(2,1/(D!G2:G7="blue"),D!F2:F7)', 'MATCH(30,D!J1:J5,0)', 'MATCH(35,D!J1:J5)', 'MATCH(35,D!J1:J5,1)', 'MATCH("apple",D!C1:C10,0)', 'MATCH("B*",D!C1:C10,0)', 'MATCH(99,D!J1:J5,0)', 'MATCH(8,D!A1:A10,0)',
  'INDEX(D!F1:I7,3,1)', 'INDEX(D!F1:I7,3,3)', 'SUM(INDEX(D!F1:I7,0,3))', 'SUM(INDEX(D!H2:I7,2,0))', 'INDEX(D!A1:A10,5)', 'INDEX(D!F1:I1,3)', 'INDEX(D!A1:B10,11,1)', 'INDEX(D!F2:F7,MATCH(90,D!H2:H7,0))', 'SUM(D!A1:INDEX(D!A1:A10,3))',
  'XLOOKUP(30,D!J1:J5,D!K1:K5)', 'XLOOKUP(35,D!J1:J5,D!K1:K5,"none")', 'XLOOKUP(35,D!J1:J5,D!K1:K5,,-1)', 'XLOOKUP(35,D!J1:J5,D!K1:K5,,1)', 'XLOOKUP("Ann",D!F2:F7,D!H2:H7,,0,-1)', 'XLOOKUP("b*",D!F2:F7,D!H2:H7,,2)', 'XMATCH(30,D!J1:J5)', 'XMATCH(35,D!J1:J5,-1)', 'XMATCH(35,D!J1:J5,1)', 'XMATCH("Ann",D!F2:F7,0,-1)',
  'ROW(D!A5)', 'COLUMN(D!C1)', 'ROWS(D!A1:B10)', 'COLUMNS(D!A1:C1)', 'SUM(ROW(D!A1:A3))', 'ADDRESS(2,3)', 'ADDRESS(2,3,2)', 'ADDRESS(2,3,4)', 'ADDRESS(2,3,1,TRUE,"Data")', 'ADDRESS(1,28,3)', 'INDIRECT("D!A"&2)', 'SUM(INDIRECT("D!A1:A3"))', 'INDIRECT("nonsense")', 'SUM(OFFSET(D!A1,1,0,3,1))', 'OFFSET(D!A1,2,1)', 'SUM(OFFSET(D!A1:A2,1,1))', 'OFFSET(D!A1,-1,0)',
  'SUM(TRANSPOSE(D!A1:A3))', 'INDEX(TRANSPOSE(D!A1:B3),2,3)', 'MDETERM(D!O1:Q3)', 'SUM(MINVERSE(D!O1:Q3))', 'INDEX(MINVERSE(D!O1:Q3),1,1)', 'SUM(MMULT(D!O1:Q3,D!O1:Q3))', 'INDEX(MMULT(D!O1:Q3,D!O1:Q3),2,3)', 'SUM(MUNIT(3))', 'SHEETS()', 'FORMULATEXT(D!A1)',
  'SUM({1,2;3,4})', 'INDEX({1,2;3,4},2,1)', 'SUM({1,2,3}*{4;5})', 'SUM(D!A1:A3*2)', 'SUM(D!A1:A3*D!B1:B3)', 'SUM(IF(D!A1:A10>5,D!B1:B10,0))', 'MAX(LEN(D!C1:C10))', 'SUM(--ISNUMBER(D!E1:E10))', 'ROWS({1,2;3,4;5,6})', 'COLUMNS({1,2;3,4;5,6})',
  // dynamic arrays
  'SUM(SEQUENCE(4))', 'SUM(SEQUENCE(2,3,10,5))', 'INDEX(SEQUENCE(2,3,10,5),2,3)', 'TEXTJOIN(",",TRUE,SORT(D!C1:C5))', 'TEXTJOIN(",",TRUE,SORT(D!A1:A5,1,-1))', 'TEXTJOIN(",",TRUE,UNIQUE(D!C1:C10))', 'TEXTJOIN(",",TRUE,UNIQUE(D!G2:G7,FALSE,TRUE))', 'SUM(FILTER(D!A1:A10,D!C1:C10="apple"))', 'TEXTJOIN(",",TRUE,FILTER(D!F2:F7,D!H2:H7>80))', 'FILTER(D!A1:A3,D!A1:A3>100,"none")',
  'TEXTJOIN(",",TRUE,SORTBY(D!F2:F7,D!H2:H7,-1))', 'TEXTJOIN(",",TRUE,SORTBY(D!F2:F7,D!G2:G7,1,D!H2:H7,-1))', 'TEXTJOIN(",",TRUE,TAKE(D!A1:A10,3))', 'TEXTJOIN(",",TRUE,TAKE(D!A1:A10,-2))', 'TEXTJOIN(",",TRUE,DROP(D!A1:A10,7))', 'TEXTJOIN(",",TRUE,CHOOSECOLS(D!F2:I3,1,-1))', 'TEXTJOIN(",",TRUE,CHOOSEROWS(D!F2:G7,1,-1))',
  'TEXTJOIN(",",TRUE,VSTACK(D!A1:A2,D!B1:B2))', 'TEXTJOIN(",",TRUE,HSTACK(D!A1:A2,D!B1:B2))', 'TEXTJOIN(",",TRUE,TOCOL(D!O1:P2))', 'TEXTJOIN(",",TRUE,TOROW(D!O1:P2,,TRUE))', 'TEXTJOIN(",",TRUE,WRAPROWS(D!A1:A5,2,"-"))', 'TEXTJOIN(",",TRUE,WRAPCOLS(D!A1:A5,2,"-"))', 'TEXTJOIN(",",TRUE,EXPAND(D!A1:A2,3,2,"-"))',
  'LET(x,5,y,x*2,x+y)', 'LET(r,D!A1:A10,SUM(r)/COUNT(r))', 'SUM(RANDARRAY(3,3))<=9', 'RANDBETWEEN(5,5)', 'ROWS(RANDARRAY(4,2))',
  // financial
  'PMT(0.05/12,360,200000)', 'PMT(0.05/12,360,200000,0,1)', 'PMT(0,10,1000)', 'FV(0.06/12,120,-200)', 'FV(0.06/12,120,-200,-500,1)', 'PV(0.08/12,240,-500)', 'PV(0.08/12,240,-500,1000,1)', 'NPER(0.01,-100,1000)', 'NPER(0,-100,1000)', 'RATE(48,-200,8000)', 'RATE(10,-1000,5000,2000)',
  'IPMT(0.1/12,1,36,8000)', 'IPMT(0.1/12,12,36,8000)', 'PPMT(0.1/12,1,36,8000)', 'PPMT(0.1/12,12,36,8000,0,1)', 'ISPMT(0.1/12,1,36,8000)', 'CUMIPMT(0.09/12,360,125000,13,24,0)', 'CUMPRINC(0.09/12,360,125000,13,24,0)',
  'NPV(0.1,D!R1:R5)', 'NPV(0.1,-1000,300,420,680)', 'IRR(D!R1:R5)', 'IRR(D!R1:R5,0.1)', 'MIRR(D!R1:R5,0.1,0.12)', 'XNPV(0.09,D!R1:R5,D!S1:S5)', 'XIRR(D!R1:R5,D!S1:S5)',
  'SLN(30000,7500,10)', 'SYD(30000,7500,10,1)', 'SYD(30000,7500,10,10)', 'DB(1000000,100000,6,1,7)', 'DB(1000000,100000,6,7,7)', 'DB(1000000,100000,6,3)', 'DDB(2400,300,10,1)', 'DDB(2400,300,10,10)', 'DDB(2400,300,10,1,1.5)',
  'EFFECT(0.0525,4)', 'NOMINAL(0.053543,4)', 'FVSCHEDULE(1,{0.09,0.11,0.1})', 'PDURATION(0.025,2000,2200)', 'RRI(96,10000,11000)',
  // database functions
  'DSUM(D!F1:I7,"Score",D!M1:M2)', 'DSUM(D!F1:I7,3,D!M1:N2)', 'DAVERAGE(D!F1:I7,"Score",D!M1:M2)', 'DCOUNT(D!F1:I7,"Score",D!M1:M2)', 'DCOUNTA(D!F1:I7,"Name",D!N1:N2)', 'DMAX(D!F1:I7,"Age",D!M1:M2)', 'DMIN(D!F1:I7,"Age",D!N1:N2)', 'DGET(D!F1:I7,"Name",D!M1:N2)', 'DGET(D!F1:I7,"Name",D!M1:M2)',
  'DPRODUCT(D!F1:I7,"Age",D!M1:M2)', 'DSTDEV(D!F1:I7,"Score",D!N1:N2)', 'DSTDEVP(D!F1:I7,"Score",D!N1:N2)', 'DVAR(D!F1:I7,"Score",D!N1:N2)', 'DVARP(D!F1:I7,"Score",D!N1:N2)',
  // errors and how they travel
  '1/0', 'SUM(D!A1:A3,1/0)', 'IFERROR(VLOOKUP("zzz",D!F1:I7,2,FALSE),"missing")', 'NoSuchName+1', 'SUM("a")', 'SUM("5",TRUE)', '"a"+1', 'COUNT(1/0)', 'AVERAGE(D!E2)', 'ISERROR(#NAME?)', 'IF(1/0,1,2)', 'AND("x")', 'CHOOSE(0,1)', 'MID("abc",0,1)', 'DATE(-1,1,1)', 'LARGE(D!A1:A10,0)', 'ACOS(2)', 'LN(0)',
];

/** Results that were checked by hand against Excel's documented behaviour, for formulas LibreOffice 24.2 cannot work out or that LibreOffice versions disagree on. */
export const EXPECTED = new Map([
  ['SUM(SEQUENCE(4))', 10], ['SUM(SEQUENCE(2,3,10,5))', 135], ['INDEX(SEQUENCE(2,3,10,5),2,3)', 35],
  ['TEXTJOIN(",",TRUE,SORT(D!C1:C5))', 'apple,apple,Banana,cherry,date'], ['TEXTJOIN(",",TRUE,SORT(D!A1:A5,1,-1))', '15,8,4.5,3,-2'],
  ['TEXTJOIN(",",TRUE,UNIQUE(D!C1:C10))', 'apple,Banana,cherry,date,Elder,fig,grape'], ['TEXTJOIN(",",TRUE,UNIQUE(D!G2:G7,FALSE,TRUE))', '#CALC!'],
  ['SUM(FILTER(D!A1:A10,D!C1:C10="apple"))', 39], ['TEXTJOIN(",",TRUE,FILTER(D!F2:F7,D!H2:H7>80))', 'Bob,Cy,Eve'], ['FILTER(D!A1:A3,D!A1:A3>100,"none")', 'none'],
  ['TEXTJOIN(",",TRUE,SORTBY(D!F2:F7,D!H2:H7,-1))', 'Cy,Bob,Eve,Ann,Dee,Ann'], ['TEXTJOIN(",",TRUE,SORTBY(D!F2:F7,D!G2:G7,1,D!H2:H7,-1))', 'Bob,Eve,Dee,Ann,Cy,Ann'],
  ['TEXTJOIN(",",TRUE,TAKE(D!A1:A10,3))', '3,8,-2'], ['TEXTJOIN(",",TRUE,TAKE(D!A1:A10,-2))', '7,12'], ['TEXTJOIN(",",TRUE,DROP(D!A1:A10,7))', '21,7,12'],
  ['TEXTJOIN(",",TRUE,CHOOSECOLS(D!F2:I3,1,-1))', 'Ann,31,Bob,45'], ['TEXTJOIN(",",TRUE,CHOOSEROWS(D!F2:G7,1,-1))', 'Ann,red,Ann,green'],
  ['TEXTJOIN(",",TRUE,VSTACK(D!A1:A2,D!B1:B2))', '3,8,2.5,1'], ['TEXTJOIN(",",TRUE,HSTACK(D!A1:A2,D!B1:B2))', '3,2.5,8,1'],
  ['TEXTJOIN(",",TRUE,TOCOL(D!O1:P2))', '2,1,1,3'], ['TEXTJOIN(",",TRUE,TOROW(D!O1:P2,,TRUE))', '2,1,1,3'],
  ['TEXTJOIN(",",TRUE,WRAPROWS(D!A1:A5,2,"-"))', '3,8,-2,15,4.5,-'], ['TEXTJOIN(",",TRUE,WRAPCOLS(D!A1:A5,2,"-"))', '3,-2,4.5,8,15,-'], ['TEXTJOIN(",",TRUE,EXPAND(D!A1:A2,3,2,"-"))', '3,-,8,-,-,-'],
  ['LET(x,5,y,x*2,x+y)', 15], ['LET(r,D!A1:A10,SUM(r)/COUNT(r))', 7.65],
  ['XLOOKUP(30,D!J1:J5,D!K1:K5)', 'thirty'], ['XLOOKUP(35,D!J1:J5,D!K1:K5,"none")', 'none'], ['XLOOKUP(35,D!J1:J5,D!K1:K5,,-1)', 'thirty'], ['XLOOKUP(35,D!J1:J5,D!K1:K5,,1)', 'forty'],
  ['XLOOKUP("Ann",D!F2:F7,D!H2:H7,,0,-1)', 58], ['XLOOKUP("b*",D!F2:F7,D!H2:H7,,2)', 85], ['XMATCH(30,D!J1:J5)', 3], ['XMATCH(35,D!J1:J5,-1)', 3], ['XMATCH(35,D!J1:J5,1)', 4], ['XMATCH("Ann",D!F2:F7,0,-1)', 6],
  ['TEXTBEFORE(D!T6,"-")', 'x'], ['TEXTBEFORE(D!T6,"-",2)', 'x-y'], ['TEXTBEFORE(D!T6,"-",-1)', 'x-y'], ['TEXTAFTER(D!T6,"-")', 'y-z'], ['TEXTAFTER(D!T6,"-",-1)', 'z'], ['TEXTAFTER(D!T6,"q")', '#N/A'],
  ['TEXTJOIN("|",TRUE,TEXTSPLIT(D!T3,","))', 'a|b;c|d'], ['TEXTJOIN("|",TRUE,TEXTSPLIT(D!T3,",",";"))', 'a|b|c|d'], ['ARRAYTOTEXT(D!A1:A3)', '3, 8, -2'], ['VALUETOTEXT("a",1)', '"a"'],
  ['ISO.CEILING(4.3,2)', 6], ['BINOM.DIST.RANGE(10,0.5,3,5)', 582 / 1024], ['ARRAYTOTEXT(D!F2:G3,1)', '{"Ann","red";"Bob","blue"}'],
  ['SUM(RANDARRAY(3,3))<=9', true], ['ROWS(RANDARRAY(4,2))', 4],
  // Excel documents 4 for #REF!. LibreOffice 24.2 agrees; LibreOffice 26.2 answers 5 for a #REF! written into the formula itself.
  ['ERROR.TYPE(#REF!)', 4],
]);

/**
 * Where Excel and LibreOffice give different answers, the engine follows Excel.
 * formula -> [the result expected here, why LibreOffice differs].
 */
export const EXCEL_DIFFERS = new Map([
  ['TRUE>5', [true, 'Excel sorts TRUE and FALSE after every number']],
  ['SUM(D!E1:E10)', [8.5, 'Excel leaves TRUE and FALSE in a range out of sums']],
  ['AVERAGE(D!E1:E10)', [2.125, 'as above']],
  ['COUNT(D!E1:E10)', [4, 'as above']],
  ['SUBTOTAL(2,D!E1:E10)', [4, 'as above']],
  ['MIN(D!E2:E4)', [0, 'as above: no numbers in the range']],
  ['SUM(--ISNUMBER(D!E1:E10))', [4, 'TRUE is not a number in Excel; every formula works on arrays']],
  ['COUNTIF(D!E1:E10,TRUE)', [1, 'Excel does not count 1 as TRUE']],
  ['COUNTIF(D!E1:E10,7)', [1, 'Excel counts the text 7 for the criterion 7']],
  ['SQRT(-1)', ['#NUM!', 'LibreOffice saves this error as #VALUE!']],
  ['SQRT(-4)+1', ['#NUM!', 'as above']],
  ['LARGE(D!A1:A10,11)', ['#NUM!', 'as above']],
  ['LARGE(D!A1:A10,0)', ['#NUM!', 'as above']],
  ['LN(0)', ['#NUM!', 'as above']],
  ['DATE(-1,1,1)', ['#NUM!', 'as above']],
  ['DGET(D!F1:I7,"Name",D!M1:N2)', ['#NUM!', 'as above: more than one record matches']],
  ['DGET(D!F1:I7,"Name",D!M1:M2)', ['#NUM!', 'as above']],
  ['MODE(1,2,3)', ['#N/A', 'Excel gives #N/A when no value repeats']],
  ['VLOOKUP(30,D!J1:L5,4,FALSE)', ['#REF!', 'Excel gives #REF! for a column beyond the table']],
  ['OFFSET(D!A1,-1,0)', ['#REF!', 'Excel gives #REF! for a reference off the sheet']],
  ['CONVERT(1,"m","kg")', ['#N/A', 'Excel gives #N/A for units that do not go together']],
  ['POWER(-8,1/3)', ['#NUM!', 'Excel has no real root of a negative number here']],
  ['CONVERT(1,"kg","lbm")', [2.2046226218487757, 'Excel uses the exact pound, 453.59237 g']],
  ['MAX("5",3)', [5, 'Excel reads a number typed as text straight into a function']],
  ['AND(TRUE,1,"true")', [true, 'as above']],
  ['SUM("5",TRUE)', [6, 'as above']],
  ['PERCENTRANK(D!A1:A10,8)', [0.555, 'Excel cuts to three digits, LibreOffice rounds']],
  ['TYPE(TRUE)', [4, 'Excel: 4 means TRUE or FALSE']],
  ['CONCATENATE("a",1,TRUE)', ['a1TRUE', 'Excel writes TRUE as text, LibreOffice writes 1']],
  ['TEXTJOIN("-",FALSE,D!E1:E5)', ['1-x-TRUE--5', 'as above']],
  ['TEXTJOIN("-",TRUE,D!E1:E5)', ['1-x-TRUE-5', 'as above']],
  ['UPPER(TRUE)', ['TRUE', 'as above']],
  ['LEN(TRUE)', [4, 'as above']],
  ['DOLLAR(-1234.567,1)', ['($1,234.6)', 'Excel puts negative currency in brackets']],
  ['DAY(60)', [29, 'Excel has a 29 February 1900']],
  ['DATEVALUE("15 March 2024")', [45366, 'Excel reads this date']],
  ['ADDRESS(2,3,1,TRUE,"Data")', ['Data!$C$2', 'Excel puts ! after a sheet name, LibreOffice a full stop']],
  ['SUM(D!A1:A3*2)', [18, 'every formula works on arrays, as in Excel 365']],
  ['SUM(D!A1:A3*D!B1:B3)', [-2.5, 'as above']],
  ['SUM(IF(D!A1:A10>5,D!B1:B10,0))', [31, 'as above']],
  ['MAX(LEN(D!C1:C10))', [6, 'as above']],
]);
