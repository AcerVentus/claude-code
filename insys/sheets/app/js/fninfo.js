// What each function is for and what it takes, for the function list and the hints while typing.
// One line per function: NAME | arguments | what it gives. Arguments in [brackets] can be left out.
const TEXT = `
# Maths
SUM|number1, [number2], …|Adds numbers.
SUMIF|range, criteria, [sum_range]|Adds the cells that meet a condition.
SUMIFS|sum_range, range1, criteria1, …|Adds the cells that meet every condition.
SUMPRODUCT|array1, [array2], …|Multiplies matching cells and adds the results.
SUMSQ|number1, [number2], …|Adds the squares of numbers.
SUMX2MY2|array_x, array_y|Adds the differences of squares.
SUMX2PY2|array_x, array_y|Adds the sums of squares.
SUMXMY2|array_x, array_y|Adds the squares of differences.
PRODUCT|number1, [number2], …|Multiplies numbers.
ABS|number|A number without its sign.
SIGN|number|1, 0 or -1 for the sign of a number.
SQRT|number|Square root.
SQRTPI|number|Square root of a number times pi.
POWER|number, power|A number raised to a power.
EXP|number|e raised to a power.
LN|number|Natural logarithm.
LOG|number, [base]|Logarithm to a base (10 if left out).
LOG10|number|Logarithm to base 10.
PI||The number pi.
INT|number|Rounds down to a whole number.
TRUNC|number, [digits]|Cuts off decimals.
ROUND|number, digits|Rounds to a number of decimals.
ROUNDUP|number, digits|Rounds away from zero.
ROUNDDOWN|number, digits|Rounds toward zero.
MROUND|number, multiple|Rounds to the nearest multiple.
CEILING|number, significance|Rounds up to a multiple.
CEILING.MATH|number, [significance], [mode]|Rounds up to a multiple.
CEILING.PRECISE|number, [significance]|Rounds up to a multiple, whatever the sign.
ISO.CEILING|number, [significance]|Rounds up to a multiple, whatever the sign.
FLOOR|number, significance|Rounds down to a multiple.
FLOOR.MATH|number, [significance], [mode]|Rounds down to a multiple.
FLOOR.PRECISE|number, [significance]|Rounds down to a multiple, whatever the sign.
EVEN|number|Rounds up to the next even number.
ODD|number|Rounds up to the next odd number.
MOD|number, divisor|The remainder of a division.
QUOTIENT|number, divisor|The whole part of a division.
GCD|number1, [number2], …|Greatest common divisor.
LCM|number1, [number2], …|Least common multiple.
FACT|number|Factorial.
FACTDOUBLE|number|Double factorial.
COMBIN|n, k|Ways to choose k from n.
COMBINA|n, k|Ways to choose k from n with repeats.
PERMUT|n, k|Ordered ways to choose k from n.
PERMUTATIONA|n, k|Ordered ways to choose with repeats.
MULTINOMIAL|number1, [number2], …|Multinomial of a set of numbers.
RAND||A random number from 0 up to 1.
RANDBETWEEN|bottom, top|A random whole number in a range.
RANDARRAY|[rows], [columns], [min], [max], [whole]|A block of random numbers.
SEQUENCE|rows, [columns], [start], [step]|A block of numbers in order.
SUBTOTAL|function_num, range1, …|A total that leaves out filtered rows.
AGGREGATE|function_num, options, range, [k]|A total that can skip hidden rows and errors.
ROMAN|number|A number as Roman numerals.
ARABIC|text|Roman numerals as a number.
BASE|number, radix, [min_length]|A number written in another base.
DECIMAL|text, radix|Text in another base as a number.
SIN|angle|Sine of an angle in radians.
COS|angle|Cosine.
TAN|angle|Tangent.
ASIN|number|Arcsine.
ACOS|number|Arccosine.
ATAN|number|Arctangent.
ATAN2|x, y|Arctangent from x and y.
SINH|number|Hyperbolic sine.
COSH|number|Hyperbolic cosine.
TANH|number|Hyperbolic tangent.
ASINH|number|Inverse hyperbolic sine.
ACOSH|number|Inverse hyperbolic cosine.
ATANH|number|Inverse hyperbolic tangent.
COT|angle|Cotangent.
COTH|number|Hyperbolic cotangent.
ACOT|number|Arccotangent.
ACOTH|number|Inverse hyperbolic cotangent.
SEC|angle|Secant.
SECH|number|Hyperbolic secant.
CSC|angle|Cosecant.
CSCH|number|Hyperbolic cosecant.
DEGREES|radians|Radians to degrees.
RADIANS|degrees|Degrees to radians.
MDETERM|matrix|Determinant of a matrix.
MINVERSE|matrix|Inverse of a matrix.
MMULT|matrix1, matrix2|Product of two matrices.
MUNIT|size|The unit matrix.
# Statistics
AVERAGE|number1, [number2], …|The mean of numbers.
AVERAGEA|value1, [value2], …|The mean, counting text as 0.
AVERAGEIF|range, criteria, [average_range]|The mean of cells that meet a condition.
AVERAGEIFS|average_range, range1, criteria1, …|The mean of cells that meet every condition.
COUNT|value1, [value2], …|How many numbers.
COUNTA|value1, [value2], …|How many cells are not empty.
COUNTBLANK|range|How many cells are empty.
COUNTIF|range, criteria|How many cells meet a condition.
COUNTIFS|range1, criteria1, …|How many rows meet every condition.
MAX|number1, [number2], …|The largest number.
MAXA|value1, [value2], …|The largest value, counting text as 0.
MAXIFS|max_range, range1, criteria1, …|The largest number among cells that meet conditions.
MIN|number1, [number2], …|The smallest number.
MINA|value1, [value2], …|The smallest value, counting text as 0.
MINIFS|min_range, range1, criteria1, …|The smallest number among cells that meet conditions.
MEDIAN|number1, [number2], …|The middle number.
MODE|number1, [number2], …|The most frequent number.
MODE.SNGL|number1, [number2], …|The most frequent number.
MODE.MULT|number1, [number2], …|All the most frequent numbers.
LARGE|array, k|The k-th largest number.
SMALL|array, k|The k-th smallest number.
RANK|number, ref, [order]|The rank of a number in a list.
RANK.EQ|number, ref, [order]|The rank of a number in a list.
RANK.AVG|number, ref, [order]|The rank, averaged for ties.
STDEV|number1, [number2], …|Standard deviation of a sample.
STDEV.S|number1, [number2], …|Standard deviation of a sample.
STDEV.P|number1, [number2], …|Standard deviation of a population.
STDEVP|number1, [number2], …|Standard deviation of a population.
STDEVA|value1, [value2], …|Sample standard deviation, counting text as 0.
STDEVPA|value1, [value2], …|Population standard deviation, counting text as 0.
VAR|number1, [number2], …|Variance of a sample.
VAR.S|number1, [number2], …|Variance of a sample.
VAR.P|number1, [number2], …|Variance of a population.
VARP|number1, [number2], …|Variance of a population.
VARA|value1, [value2], …|Sample variance, counting text as 0.
VARPA|value1, [value2], …|Population variance, counting text as 0.
AVEDEV|number1, [number2], …|Mean distance from the mean.
DEVSQ|number1, [number2], …|Sum of squared distances from the mean.
GEOMEAN|number1, [number2], …|Geometric mean.
HARMEAN|number1, [number2], …|Harmonic mean.
KURT|number1, [number2], …|Kurtosis.
SKEW|number1, [number2], …|Skewness of a sample.
SKEW.P|number1, [number2], …|Skewness of a population.
TRIMMEAN|array, percent|The mean without the outer values.
PERCENTILE|array, k|The value at a percentile (0 to 1).
PERCENTILE.INC|array, k|The value at a percentile, ends included.
PERCENTILE.EXC|array, k|The value at a percentile, ends left out.
QUARTILE|array, quart|A quartile.
QUARTILE.INC|array, quart|A quartile, ends included.
QUARTILE.EXC|array, quart|A quartile, ends left out.
PERCENTRANK|array, x, [digits]|Where a value stands, as a share.
PERCENTRANK.INC|array, x, [digits]|Where a value stands, ends included.
PERCENTRANK.EXC|array, x, [digits]|Where a value stands, ends left out.
CORREL|array1, array2|Correlation of two lists.
PEARSON|array1, array2|Pearson correlation.
RSQ|known_y, known_x|R squared of a straight-line fit.
COVAR|array1, array2|Covariance of a population.
COVARIANCE.P|array1, array2|Covariance of a population.
COVARIANCE.S|array1, array2|Covariance of a sample.
SLOPE|known_y, known_x|Slope of the fitted line.
INTERCEPT|known_y, known_x|Where the fitted line crosses the y axis.
STEYX|known_y, known_x|Standard error of the fitted line.
FORECAST|x, known_y, known_x|A value on the fitted line.
FORECAST.LINEAR|x, known_y, known_x|A value on the fitted line.
TREND|known_y, [known_x], [new_x], [const]|Values on the fitted line.
LINEST|known_y, [known_x], [const], [stats]|The fitted line's slope and intercept.
FREQUENCY|data, bins|How many values fall in each bin.
STANDARDIZE|x, mean, standard_dev|A value as a z-score.
FISHER|x|Fisher transformation.
FISHERINV|y|Inverse Fisher transformation.
PHI|x|Density of the standard normal distribution.
GAUSS|z|Chance of falling between the mean and z.
NORM.DIST|x, mean, standard_dev, cumulative|Normal distribution.
NORMDIST|x, mean, standard_dev, cumulative|Normal distribution.
NORM.INV|probability, mean, standard_dev|Inverse of the normal distribution.
NORMINV|probability, mean, standard_dev|Inverse of the normal distribution.
NORM.S.DIST|z, cumulative|Standard normal distribution.
NORMSDIST|z|Standard normal distribution.
NORM.S.INV|probability|Inverse of the standard normal distribution.
NORMSINV|probability|Inverse of the standard normal distribution.
LOGNORM.DIST|x, mean, standard_dev, cumulative|Lognormal distribution.
LOGNORMDIST|x, mean, standard_dev|Lognormal distribution.
LOGNORM.INV|probability, mean, standard_dev|Inverse of the lognormal distribution.
LOGINV|probability, mean, standard_dev|Inverse of the lognormal distribution.
T.DIST|x, deg_freedom, cumulative|Student's t distribution, left tail.
T.DIST.2T|x, deg_freedom|Student's t distribution, two tails.
T.DIST.RT|x, deg_freedom|Student's t distribution, right tail.
TDIST|x, deg_freedom, tails|Student's t distribution.
T.INV|probability, deg_freedom|Inverse of the t distribution.
T.INV.2T|probability, deg_freedom|Inverse of the two-tailed t distribution.
TINV|probability, deg_freedom|Inverse of the two-tailed t distribution.
T.TEST|array1, array2, tails, type|Chance from a t-test.
TTEST|array1, array2, tails, type|Chance from a t-test.
CHISQ.DIST|x, deg_freedom, cumulative|Chi-squared distribution.
CHISQ.DIST.RT|x, deg_freedom|Chi-squared distribution, right tail.
CHIDIST|x, deg_freedom|Chi-squared distribution, right tail.
CHISQ.INV|probability, deg_freedom|Inverse of the chi-squared distribution.
CHISQ.INV.RT|probability, deg_freedom|Inverse of the right-tailed chi-squared distribution.
CHIINV|probability, deg_freedom|Inverse of the right-tailed chi-squared distribution.
CHISQ.TEST|actual_range, expected_range|Chance from a chi-squared test.
CHITEST|actual_range, expected_range|Chance from a chi-squared test.
F.DIST|x, deg_freedom1, deg_freedom2, cumulative|F distribution.
F.DIST.RT|x, deg_freedom1, deg_freedom2|F distribution, right tail.
FDIST|x, deg_freedom1, deg_freedom2|F distribution, right tail.
F.INV|probability, deg_freedom1, deg_freedom2|Inverse of the F distribution.
F.INV.RT|probability, deg_freedom1, deg_freedom2|Inverse of the right-tailed F distribution.
FINV|probability, deg_freedom1, deg_freedom2|Inverse of the right-tailed F distribution.
F.TEST|array1, array2|Chance from an F-test.
FTEST|array1, array2|Chance from an F-test.
Z.TEST|array, x, [sigma]|Chance from a z-test.
ZTEST|array, x, [sigma]|Chance from a z-test.
BINOM.DIST|successes, trials, probability, cumulative|Binomial distribution.
BINOMDIST|successes, trials, probability, cumulative|Binomial distribution.
BINOM.DIST.RANGE|trials, probability, successes, [successes2]|Chance of a number of successes in a range.
BINOM.INV|trials, probability, alpha|Smallest count whose chance reaches alpha.
CRITBINOM|trials, probability, alpha|Smallest count whose chance reaches alpha.
NEGBINOM.DIST|failures, successes, probability, cumulative|Negative binomial distribution.
NEGBINOMDIST|failures, successes, probability|Negative binomial distribution.
POISSON.DIST|x, mean, cumulative|Poisson distribution.
POISSON|x, mean, cumulative|Poisson distribution.
EXPON.DIST|x, lambda, cumulative|Exponential distribution.
EXPONDIST|x, lambda, cumulative|Exponential distribution.
WEIBULL.DIST|x, alpha, beta, cumulative|Weibull distribution.
WEIBULL|x, alpha, beta, cumulative|Weibull distribution.
GAMMA|number|Gamma function.
GAMMALN|number|Logarithm of the gamma function.
GAMMALN.PRECISE|number|Logarithm of the gamma function.
GAMMA.DIST|x, alpha, beta, cumulative|Gamma distribution.
GAMMADIST|x, alpha, beta, cumulative|Gamma distribution.
GAMMA.INV|probability, alpha, beta|Inverse of the gamma distribution.
GAMMAINV|probability, alpha, beta|Inverse of the gamma distribution.
BETA.DIST|x, alpha, beta, cumulative, [A], [B]|Beta distribution.
BETADIST|x, alpha, beta, [A], [B]|Beta distribution.
BETA.INV|probability, alpha, beta, [A], [B]|Inverse of the beta distribution.
BETAINV|probability, alpha, beta, [A], [B]|Inverse of the beta distribution.
HYPGEOM.DIST|sample_s, sample_size, population_s, population_size, cumulative|Hypergeometric distribution.
HYPGEOMDIST|sample_s, sample_size, population_s, population_size|Hypergeometric distribution.
CONFIDENCE|alpha, standard_dev, size|Confidence interval for a mean.
CONFIDENCE.NORM|alpha, standard_dev, size|Confidence interval using the normal distribution.
CONFIDENCE.T|alpha, standard_dev, size|Confidence interval using the t distribution.
ERF|lower, [upper]|Error function.
ERF.PRECISE|x|Error function.
ERFC|x|Complementary error function.
ERFC.PRECISE|x|Complementary error function.
# Logic
IF|test, value_if_true, [value_if_false]|One value when a test is true, another when not.
IFS|test1, value1, [test2, value2], …|The value for the first test that is true.
IFERROR|value, value_if_error|A value, or something else when it is an error.
IFNA|value, value_if_na|A value, or something else when it is #N/A.
AND|logical1, [logical2], …|TRUE when everything is true.
OR|logical1, [logical2], …|TRUE when anything is true.
XOR|logical1, [logical2], …|TRUE when an odd number of things are true.
NOT|logical|Turns TRUE into FALSE and FALSE into TRUE.
TRUE||The value TRUE.
FALSE||The value FALSE.
SWITCH|value, match1, result1, …, [default]|The result for the first match.
CHOOSE|index, value1, [value2], …|The value at a position in a list.
LET|name1, value1, …, calculation|Names values and uses them in a calculation.
# Text
CONCAT|text1, [text2], …|Joins texts.
CONCATENATE|text1, [text2], …|Joins texts.
TEXTJOIN|delimiter, ignore_empty, text1, …|Joins texts with something between them.
LEFT|text, [count]|The first characters of a text.
RIGHT|text, [count]|The last characters of a text.
MID|text, start, count|Characters from the middle of a text.
LEN|text|How many characters a text has.
FIND|find_text, within_text, [start]|Where one text is inside another (exact case).
SEARCH|find_text, within_text, [start]|Where one text is inside another (any case, wildcards).
SUBSTITUTE|text, old_text, new_text, [instance]|Replaces one text with another.
REPLACE|old_text, start, count, new_text|Replaces characters by position.
TRIM|text|Removes extra spaces.
CLEAN|text|Removes characters that cannot be printed.
UPPER|text|Capital letters.
LOWER|text|Small letters.
PROPER|text|A capital at the start of each word.
REPT|text, times|Repeats a text.
EXACT|text1, text2|TRUE when two texts are the same, case included.
TEXT|value, format|A number as text in a number format.
VALUE|text|Text as a number.
NUMBERVALUE|text, [decimal_separator], [group_separator]|Text as a number, with given separators.
FIXED|number, [decimals], [no_commas]|A number as text with fixed decimals.
DOLLAR|number, [decimals]|A number as currency text.
CHAR|number|The character for a code.
CODE|text|The code of the first character.
UNICHAR|number|The character for a Unicode number.
UNICODE|text|The Unicode number of the first character.
T|value|The value when it is text, else nothing.
TEXTBEFORE|text, delimiter, [instance]|The text before a delimiter.
TEXTAFTER|text, delimiter, [instance]|The text after a delimiter.
TEXTSPLIT|text, col_delimiter, [row_delimiter]|Splits text into cells.
ARRAYTOTEXT|array, [format]|The values of a range as one text.
VALUETOTEXT|value, [format]|A value as text.
# Date and time
TODAY||Today's date.
NOW||The date and time now.
DATE|year, month, day|A date from its parts.
TIME|hour, minute, second|A time from its parts.
YEAR|date|The year of a date.
MONTH|date|The month of a date.
DAY|date|The day of the month.
HOUR|time|The hour of a time.
MINUTE|time|The minute of a time.
SECOND|time|The second of a time.
WEEKDAY|date, [type]|The day of the week as a number.
WEEKNUM|date, [type]|The week of the year.
ISOWEEKNUM|date|The ISO week of the year.
EDATE|start_date, months|A date some months later or earlier.
EOMONTH|start_date, months|The last day of a month.
DAYS|end_date, start_date|Days between two dates.
DAYS360|start_date, end_date, [method]|Days between dates in a 360-day year.
DATEDIF|start_date, end_date, unit|Whole years ("y"), months ("m") or days ("d") between dates.
YEARFRAC|start_date, end_date, [basis]|The part of a year between two dates.
NETWORKDAYS|start_date, end_date, [holidays]|Working days between two dates.
NETWORKDAYS.INTL|start_date, end_date, [weekend], [holidays]|Working days, with your own weekend.
WORKDAY|start_date, days, [holidays]|The date a number of working days away.
WORKDAY.INTL|start_date, days, [weekend], [holidays]|As WORKDAY, with your own weekend.
DATEVALUE|date_text|A date written as text, as a date.
TIMEVALUE|time_text|A time written as text, as a time.
# Lookup
VLOOKUP|lookup_value, table, column, [approximate]|Finds a value in the first column and returns one from the same row.
HLOOKUP|lookup_value, table, row, [approximate]|Finds a value in the first row and returns one from the same column.
XLOOKUP|lookup_value, lookup_range, return_range, [if_not_found], [match_mode], [search_mode]|Finds a value in one range and returns the match from another.
LOOKUP|lookup_value, lookup_range, [result_range]|Finds a value in a sorted list.
MATCH|lookup_value, range, [match_type]|The position of a value in a list.
XMATCH|lookup_value, range, [match_mode], [search_mode]|The position of a value in a list.
INDEX|range, row, [column]|The value at a position in a range.
OFFSET|reference, rows, columns, [height], [width]|A range moved from a starting point.
INDIRECT|ref_text|The range a text names.
ROW|[reference]|The row number.
COLUMN|[reference]|The column number.
ROWS|range|How many rows a range has.
COLUMNS|range|How many columns a range has.
ADDRESS|row, column, [abs], [a1], [sheet]|A cell address as text.
TRANSPOSE|range|Swaps rows and columns.
FILTER|range, include, [if_empty]|The rows that meet a condition.
SORT|range, [sort_index], [order], [by_column]|A range, sorted.
SORTBY|range, by_range1, [order1], …|A range sorted by another range.
UNIQUE|range, [by_column], [exactly_once]|The different values of a range.
TAKE|array, rows, [columns]|The first or last rows or columns.
DROP|array, rows, [columns]|A range without its first or last rows or columns.
CHOOSECOLS|array, column1, …|Some columns of a range.
CHOOSEROWS|array, row1, …|Some rows of a range.
VSTACK|array1, [array2], …|Ranges one under the other.
HSTACK|array1, [array2], …|Ranges side by side.
TOCOL|array, [ignore], [by_column]|A range as one column.
TOROW|array, [ignore], [by_column]|A range as one row.
WRAPROWS|vector, wrap_count, [pad]|A list wrapped into rows.
WRAPCOLS|vector, wrap_count, [pad]|A list wrapped into columns.
EXPAND|array, rows, [columns], [pad]|A range padded to a size.
HYPERLINK|link, [friendly_name]|A link to click.
FORMULATEXT|reference|The formula of a cell as text.
SHEET|[value]|The number of a sheet.
SHEETS||How many sheets the workbook has.
# Information
ISBLANK|value|TRUE for an empty cell.
ISNUMBER|value|TRUE for a number.
ISTEXT|value|TRUE for text.
ISNONTEXT|value|TRUE for anything but text.
ISLOGICAL|value|TRUE for TRUE or FALSE.
ISERROR|value|TRUE for any error.
ISERR|value|TRUE for any error except #N/A.
ISNA|value|TRUE for #N/A.
ISEVEN|number|TRUE for an even number.
ISODD|number|TRUE for an odd number.
ISREF|value|TRUE for a reference.
ISFORMULA|reference|TRUE when a cell holds a formula.
N|value|A value as a number.
NA||The error #N/A.
TYPE|value|A number for the kind of a value.
ERROR.TYPE|error|A number for the kind of an error.
CELL|info_type, [reference]|Something about a cell, such as "row" or "address".
# Financial
PMT|rate, periods, present_value, [future_value], [type]|The payment for a loan.
IPMT|rate, period, periods, present_value, [future_value], [type]|The interest part of a payment.
PPMT|rate, period, periods, present_value, [future_value], [type]|The principal part of a payment.
ISPMT|rate, period, periods, present_value|Interest for a period with even principal payments.
CUMIPMT|rate, periods, present_value, start, end, type|Interest paid between two periods.
CUMPRINC|rate, periods, present_value, start, end, type|Principal paid between two periods.
FV|rate, periods, payment, [present_value], [type]|Future value of an investment.
FVSCHEDULE|principal, schedule|Future value with changing rates.
PV|rate, periods, payment, [future_value], [type]|Present value of an investment.
NPV|rate, value1, [value2], …|Net present value of regular cash flows.
XNPV|rate, values, dates|Net present value of cash flows on dates.
IRR|values, [guess]|Internal rate of return.
XIRR|values, dates, [guess]|Internal rate of return for cash flows on dates.
MIRR|values, finance_rate, reinvest_rate|Modified internal rate of return.
NPER|rate, payment, present_value, [future_value], [type]|How many periods an investment takes.
RATE|periods, payment, present_value, [future_value], [type], [guess]|The interest rate per period.
EFFECT|nominal_rate, periods_per_year|Effective yearly interest rate.
NOMINAL|effective_rate, periods_per_year|Nominal yearly interest rate.
PDURATION|rate, present_value, future_value|Periods needed to reach a value.
RRI|periods, present_value, future_value|The rate that grows one value into another.
SLN|cost, salvage, life|Straight-line depreciation.
SYD|cost, salvage, life, period|Sum-of-years depreciation.
DB|cost, salvage, life, period, [month]|Fixed declining balance depreciation.
DDB|cost, salvage, life, period, [factor]|Double declining balance depreciation.
DOLLARDE|fractional_dollar, fraction|A price in fractions as a decimal.
DOLLARFR|decimal_dollar, fraction|A decimal price in fractions.
# Engineering
CONVERT|number, from_unit, to_unit|Changes a measure from one unit to another.
DELTA|number1, [number2]|1 when two numbers are equal.
GESTEP|number, [step]|1 when a number is at least a step.
BITAND|number1, number2|Bitwise AND.
BITOR|number1, number2|Bitwise OR.
BITXOR|number1, number2|Bitwise XOR.
BITLSHIFT|number, shift|Shifts bits left.
BITRSHIFT|number, shift|Shifts bits right.
BIN2DEC|number|Binary to decimal.
BIN2HEX|number, [places]|Binary to hexadecimal.
BIN2OCT|number, [places]|Binary to octal.
DEC2BIN|number, [places]|Decimal to binary.
DEC2HEX|number, [places]|Decimal to hexadecimal.
DEC2OCT|number, [places]|Decimal to octal.
HEX2BIN|number, [places]|Hexadecimal to binary.
HEX2DEC|number|Hexadecimal to decimal.
HEX2OCT|number, [places]|Hexadecimal to octal.
OCT2BIN|number, [places]|Octal to binary.
OCT2DEC|number|Octal to decimal.
OCT2HEX|number, [places]|Octal to hexadecimal.
# Database
DSUM|database, field, criteria|Adds a column of the records that match.
DAVERAGE|database, field, criteria|The mean of a column of the records that match.
DCOUNT|database, field, criteria|How many matching records hold a number.
DCOUNTA|database, field, criteria|How many matching records are not empty.
DMAX|database, field, criteria|The largest value among matching records.
DMIN|database, field, criteria|The smallest value among matching records.
DGET|database, field, criteria|The value of the one record that matches.
DPRODUCT|database, field, criteria|Multiplies a column of the records that match.
DSTDEV|database, field, criteria|Sample standard deviation of matching records.
DSTDEVP|database, field, criteria|Population standard deviation of matching records.
DVAR|database, field, criteria|Sample variance of matching records.
DVARP|database, field, criteria|Population variance of matching records.
`;

/** name -> { name, category, args, text } */
export const FN_INFO = new Map();
export const FN_CATEGORIES = [];
{
  let category = '';
  for (const line of TEXT.split('\n')) {
    if (!line) continue;
    if (line.startsWith('# ')) { category = line.slice(2); FN_CATEGORIES.push(category); continue; }
    const [name, args, text] = line.split('|');
    FN_INFO.set(name, { name, category, args, text });
  }
}
/** The names that begin with what was typed, the common ones first. */
const COMMON = ['SUM', 'AVERAGE', 'COUNT', 'IF', 'VLOOKUP', 'XLOOKUP', 'MAX', 'MIN', 'SUMIF', 'COUNTIF', 'INDEX', 'MATCH', 'ROUND', 'IFERROR', 'TEXT', 'TODAY', 'CONCAT', 'LEFT', 'RIGHT', 'LEN', 'FILTER', 'SORT', 'UNIQUE', 'AND', 'OR', 'DATE'];
export function suggestFunctions(prefix, limit = 8) {
  const p = prefix.toUpperCase();
  if (!p) return [];
  const all = [...FN_INFO.keys()].filter((n) => n.startsWith(p));
  all.sort((a, b) => { const ia = COMMON.indexOf(a), ib = COMMON.indexOf(b); if ((ia >= 0) !== (ib >= 0)) return ia >= 0 ? -1 : 1; if (ia >= 0) return ia - ib; return a.length - b.length || (a < b ? -1 : 1); });
  return all.slice(0, limit);
}
