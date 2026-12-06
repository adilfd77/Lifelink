// Drop-in replacement for lib/core/backend/api_client.dart in the Flutter app
// once the real backend is connected (see README "Connecting the Flutter app").
import 'dart:async';
import 'dart:convert';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:http/http.dart' as http;

/// Base URL of the deployed API. Android emulator -> http://10.0.2.2:3000
const String kApiBaseUrl = String.fromEnvironment(
  'API_BASE_URL',
  defaultValue: 'http://10.0.2.2:3000',
);

class ApiException implements Exception {
  final String message;
  final String code;
  final int status;
  ApiException(this.message, {this.code = 'error', this.status = 0});

  @override
  String toString() => message;
}

class ApiClient {
  Future<Map<String, dynamic>> get(String path, {Map<String, String>? query}) =>
      _send('GET', path, query: query);

  Future<Map<String, dynamic>> post(String path, [Map<String, dynamic>? body]) =>
      _send('POST', path, body: body ?? <String, dynamic>{});

  Future<Map<String, dynamic>> put(String path, Map<String, dynamic> body) =>
      _send('PUT', path, body: body);

  Future<Map<String, dynamic>> patch(String path, Map<String, dynamic> body) =>
      _send('PATCH', path, body: body);

  Future<Map<String, dynamic>> delete(String path) => _send('DELETE', path);

  Future<Map<String, dynamic>> _send(
    String method,
    String path, {
    Map<String, dynamic>? body,
    Map<String, String>? query,
  }) async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      throw ApiException('Please sign in again.', code: 'unauthenticated', status: 401);
    }
    final token = await user.getIdToken();
    final uri = Uri.parse('$kApiBaseUrl$path').replace(queryParameters: query);
    final headers = {
      'Authorization': 'Bearer $token',
      'Content-Type': 'application/json',
    };
    try {
      late http.Response res;
      switch (method) {
        case 'GET':
          res = await http.get(uri, headers: headers);
        case 'POST':
          res = await http.post(uri, headers: headers, body: jsonEncode(body ?? {}));
        case 'PUT':
          res = await http.put(uri, headers: headers, body: jsonEncode(body ?? {}));
        case 'PATCH':
          res = await http.patch(uri, headers: headers, body: jsonEncode(body ?? {}));
        default:
          res = await http.delete(uri, headers: headers);
      }
      final text = utf8.decode(res.bodyBytes);
      final json = text.isEmpty ? <String, dynamic>{} : jsonDecode(text) as Map<String, dynamic>;
      if (res.statusCode >= 200 && res.statusCode < 300) return json;
      final err = (json['error'] as Map?) ?? const {};
      throw ApiException(
        (err['message'] ?? 'Request failed (${res.statusCode}).').toString(),
        code: (err['code'] ?? 'error').toString(),
        status: res.statusCode,
      );
    } on ApiException {
      rethrow;
    } on TimeoutException {
      throw ApiException('The server did not respond. Try again.', code: 'timeout');
    } catch (e) {
      throw ApiException('Cannot reach the server. Check your internet connection.', code: 'network');
    }
  }
}

/// Public (no token) calls for one-time codes and password reset.
class PublicApi {
  Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body) async {
    try {
      final res = await http.post(
        Uri.parse('$kApiBaseUrl$path'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode(body),
      );
      final text = utf8.decode(res.bodyBytes);
      final json = text.isEmpty ? <String, dynamic>{} : jsonDecode(text) as Map<String, dynamic>;
      if (res.statusCode >= 200 && res.statusCode < 300) return json;
      final err = (json['error'] as Map?) ?? const {};
      throw ApiException((err['message'] ?? 'Request failed.').toString(),
          code: (err['code'] ?? 'error').toString(), status: res.statusCode);
    } on ApiException {
      rethrow;
    } catch (_) {
      throw ApiException('Cannot reach the server. Check your internet connection.', code: 'network');
    }
  }
}
