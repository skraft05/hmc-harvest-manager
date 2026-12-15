import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/trial/status')

export default route
export { route as GET }
